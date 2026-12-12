/**
 * なぜ: 今の配線(select の value と change)を変えずに、選択肢を連結ボタンで見せるため。
 * select は隠して値の置き場として残し、ラジオ → select は value を書いて input・change を送る。
 * コードから select.value・disabled を書き換えたときは refresh() でラジオに映す
 */
export function segmented(select: HTMLSelectElement): { refresh(): void } {
  const group = document.createElement('span');
  group.className = 'sg';
  group.setAttribute('role', 'radiogroup');
  group.setAttribute('aria-label', select.getAttribute('aria-label') ?? select.title ?? select.id);
  if (select.title) group.title = select.title;
  select.after(group);
  select.hidden = true;
  let built = '';
  let radios: HTMLInputElement[] = [];

  // 選択肢が変わったときだけ作り直す(毎回作り直すと、矢印キーで選んでいる途中にフォーカスが消える)
  const build = () => {
    const opts = [...select.options];
    built = opts.map((o) => o.value).join('\n');
    radios = opts.map((o) => {
      const r = document.createElement('input');
      r.type = 'radio';
      r.name = `${select.id}-seg`;
      r.value = o.value;
      r.addEventListener('change', () => {
        if (!r.checked || select.value === r.value) return;
        select.value = r.value;
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const label = document.createElement('label');
      label.append(r, o.dataset.short ?? o.text);
      label.title = o.title || (o.dataset.short ? o.text : '');
      return r;
    });
    group.replaceChildren(...radios.map((r) => r.parentElement!));
  };

  const refresh = () => {
    if ([...select.options].map((o) => o.value).join('\n') !== built) build();
    radios.forEach((r, i) => {
      const o = select.options[i];
      r.checked = o.value === select.value;
      r.disabled = select.disabled || o.disabled;
      r.parentElement!.classList.toggle('off', r.disabled);
    });
  };
  refresh();
  return { refresh };
}
