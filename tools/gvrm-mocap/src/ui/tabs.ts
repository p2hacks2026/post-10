const KEY = 'gvrm-mocap.inspectorTab';

/**
 * なぜ: インスペクタの中身を右端の縦アイコンで切り替え、最後に開いたタブを次に開いたときも出すため。
 * 上下の矢印・Home・End でタブを移る(縦並びなので、← → のコマ送りとはぶつからない)。今のタブ名を返す関数を返す
 */
export function initTabs(rail: HTMLElement, heading: HTMLElement, onChange: (tab: string) => void): () => string {
  const tabs = [...rail.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  let current = '';
  const select = (tab: HTMLButtonElement, focus = false) => {
    current = tab.dataset.tab!;
    for (const t of tabs) {
      const on = t === tab;
      t.setAttribute('aria-selected', String(on));
      t.tabIndex = on ? 0 : -1;
      document.getElementById(t.getAttribute('aria-controls')!)!.hidden = !on;
    }
    heading.textContent = tab.title;
    localStorage.setItem(KEY, current);
    if (focus) tab.focus();
    onChange(current);
  };
  for (const t of tabs) t.addEventListener('click', () => select(t));
  rail.addEventListener('keydown', (e) => {
    const i = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    select(tabs[(next + tabs.length) % tabs.length], true);
  });
  select(tabs.find((t) => t.dataset.tab === localStorage.getItem(KEY)) ?? tabs[0]);
  return () => current;
}
