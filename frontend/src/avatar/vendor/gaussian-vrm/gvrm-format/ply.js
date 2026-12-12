// Copyright (c) 2025 naruya
// Licensed under the MIT License. See LICENSE file in the project root for full license information.


export class PLYParser {
  constructor() {
    this.header = null;
    this.vertexCount = 0;
    this.properties = [];
    this.propertyTypes = new Map([
      ['char', 1], ['uchar', 1],
      ['short', 2], ['ushort', 2],
      ['int', 4], ['uint', 4],
      ['float', 4], ['double', 8]
    ]);
  }

  async parsePLY(url, showProgress, coordinatesOnly = false, signal) {
    const response = await fetch(url, { signal });
    if (!response.ok) throw new Error(`PLY load failed (HTTP ${response.status})`);
    const display = document.getElementById('loaddisplay');
    let arrayBuffer;
    if (showProgress && display && url.endsWith('.ply')) {
      const reader = response.body.getReader();
      const chunks = [];
      const totalLength = Number(response.headers.get('content-length'));
      let loaded = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.length;
        display.textContent = totalLength
          ? `${(loaded / totalLength * 100).toFixed(1)}% (1/2)`
          : `${loaded} bytes loaded (1/2)`;
      }
      const bytes = new Uint8Array(loaded);
      let position = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, position);
        position += chunk.length;
      }
      arrayBuffer = bytes.buffer;
    } else {
      arrayBuffer = await response.arrayBuffer();
    }
    const data = new DataView(arrayBuffer);
    const { header, bodyOffset, vertexCount, properties, vertexSize } = this.readHeader(arrayBuffer);
    this.header = header;
    this.vertexCount = vertexCount;
    this.properties = properties;
    let offset = bodyOffset;

    const vertices = [];
    let propertyOffset = 0;
    const fields = [];
    for (const prop of this.properties) {
      if (!coordinatesOnly || ['x', 'y', 'z'].includes(prop.name)) {
        fields.push({ ...prop, offset: propertyOffset });
      }
      propertyOffset += this.propertyTypes.get(prop.type);
    }

    for (let i = 0; i < this.vertexCount; i++) {
      const vertex = { rawData: new Uint8Array(arrayBuffer, offset, vertexSize) };
      for (const field of fields) {
        vertex[field.name] = field.type === 'float' ? data.getFloat32(offset + field.offset, true) : undefined;
      }
      vertices.push(vertex);
      offset += vertexSize;

      if (i % 10000 === 0) {
        const progress = (i / this.vertexCount) * 100;
        const loaddisplay = document.getElementById('loaddisplay');
        if (loaddisplay) {
          await new Promise(resolve => {
            requestAnimationFrame(() => {
              loaddisplay.innerHTML = `${progress.toFixed(1)}% (2/2)`;
              resolve();
            });
          });
        }
      }
    }
    const loaddisplayFinal = document.getElementById('loaddisplay');
    if (loaddisplayFinal) {
      loaddisplayFinal.innerHTML = `${(100).toFixed(1)}% (2/2)`;
    }

    return {
      header: this.header,
      vertices: vertices,
      vertexCount: this.vertexCount,
      vertexSize: vertexSize
    };
  }

  readHeader(buffer) {
    const bytes = new Uint8Array(buffer);
    const decoder = new TextDecoder();
    const header = [];
    let start = 0;
    let format;
    let vertexCount;
    let element;
    let hasOtherElements = false;
    const properties = [];
    while (start < bytes.length) {
      const end = bytes.indexOf(10, start);
      if (end === -1) break;
      const line = decoder.decode(bytes.subarray(start, end)).trim();
      start = end + 1;
      if (!line) continue;
      header.push(line);
      const [keyword, name, value] = line.split(/\s+/);
      if (keyword === 'end_header') {
        const vertexSize = properties.reduce((size, property) => size + this.propertyTypes.get(property.type), 0);
        return { header, bodyOffset: start, format, vertexCount, vertexSize, properties, hasOtherElements };
      }
      if (keyword === 'format') format = name;
      if (keyword === 'element') {
        element = name;
        if (element === 'vertex') vertexCount = Number(value);
        else if (Number(value) !== 0) hasOtherElements = true;
      }
      if (keyword === 'property' && element === 'vertex') properties.push({ type: name, name: value });
    }
    throw new Error('PLY ヘッダーに end_header が見つからない。');
  }

  selectVertexRows(buffer, indices, expectedCount) {
    const { format, hasOtherElements, header, bodyOffset, vertexCount, vertexSize } = this.readHeader(buffer);
    // Other elements can reference vertex indices, so only compact fixed-width splat data.
    if (format !== 'binary_little_endian' || hasOtherElements || !Number.isSafeInteger(vertexSize) || vertexSize <= 0) {
      return buffer;
    }
    const vertexDataEnd = bodyOffset + vertexCount * vertexSize;
    if (vertexCount !== expectedCount || vertexDataEnd > buffer.byteLength) {
      throw new Error('PLY と点の割り当てデータの件数が一致しない。');
    }
    if (vertexDataEnd < buffer.byteLength) return buffer;
    const filteredHeader = header.map(line => /^element\s+vertex\s/.test(line) ? `element vertex ${indices.length}` : line);
    const headerBytes = new TextEncoder().encode(filteredHeader.join('\n') + '\n');
    const result = new Uint8Array(headerBytes.length + indices.length * vertexSize);
    const bytes = new Uint8Array(buffer);
    result.set(headerBytes);
    for (let i = 0; i < indices.length; i++) {
      const offset = bodyOffset + indices[i] * vertexSize;
      result.set(bytes.subarray(offset, offset + vertexSize), headerBytes.length + i * vertexSize);
    }
    return result.buffer;
  }

  createPLYFile(header, vertices, vertexSize) {
    const headerStr = header.join('\n') + '\n';
    const encoder = new TextEncoder();
    const headerArray = encoder.encode(headerStr);

    const finalArray = new Uint8Array(headerArray.length + vertices.length * vertexSize);
    finalArray.set(headerArray);
    vertices.forEach((vertex, index) => {
      finalArray.set(vertex.rawData, headerArray.length + index * vertexSize);
    });

    return finalArray;
  }

  async splitPLY(plyUrl, sceneSplatIndices, expectedCount, signal) {
    const plyData = await this.parsePLY(plyUrl, false, true, signal);
    signal?.throwIfAborted();
    if (expectedCount !== undefined && plyData.vertices.length !== expectedCount) {
      throw new Error('PLY と点の割り当てデータの件数が一致しない。');
    }

    const createModifiedHeader = (vertexCount) => {
      return plyData.header.map(line => {
        if (line.startsWith('element vertex')) {
          return `element vertex ${vertexCount}`;
        }
        return line;
      });
    };

    const sceneUrls = [];
    try {
      for (const indices of Object.values(sceneSplatIndices)) {
        const sceneVertices = indices.map(index => plyData.vertices[index]);
        const scenePlyData = this.createPLYFile(
          createModifiedHeader(sceneVertices.length),
          sceneVertices,
          plyData.vertexSize
        );
        const blob = new Blob([scenePlyData], { type: 'application/octet-stream' });
        sceneUrls.push(URL.createObjectURL(blob));
      }
      return sceneUrls;
    } catch (error) {
      for (const url of sceneUrls) URL.revokeObjectURL(url);
      throw error;
    }
  }
}
