// ひとこと追加：どの画面からでも、1行書いて Enter で入る
//   ・ふつうに書く            → やりたいことリスト（📍行きたい／✨やりたい）
//   ・「明日 ランチ」「12/20 映画」 → 会う日（日にちを読み取って自動で切りかえ）
//   ・Googleマップのリンクを貼る → 場所つきの「行きたいところ」
//   ・同じ日に予定があれば、その日に「やること」を足す（予定が2つに割れない）
//   続けて何件でも入れられる（入れたものは下に出て、すぐ取り消せる）
import { html, React } from '../lib/html.js';
import { go } from '../lib/router.js';
import { saveItem, deleteItem, getItem } from '../lib/store.js';
import { newId } from '../lib/ids.js';
import { todayStr, addDays, fmtDate, fmtLong, weekdayOf } from '../lib/dates.js';
import { extractDate, splitUrl, groupWishes, linkTodos, bookForNewClub, planTitle } from '../lib/logic.js';
import { guessEmoji } from '../lib/emoji.js';
import { isMapsLink, resolveMapsLink } from '../lib/places.js';
import { Icon } from './icons.js';
import { Sheet, toast } from './components.js';
import { wishEmoji } from './rows.js';
import { fold } from './WishTab.js';

const { useState, useEffect, useRef, useMemo } = React;

const MODES = [
  { id: 'go', label: '📍 行きたい' },
  { id: 'do', label: '✨ やりたい' },
  { id: 'plan', label: '📅 会う日' },
  { id: 'book', label: '📚 本' },
];
const PH = {
  go: '例）鎌倉のしらす丼、マップのリンクを貼ってもOK',
  do: '例）ボウリングで100点こえる',
  plan: '例）明日 ランチ／12/20 映画／土曜にカフェ',
};

// 書きかけ（部屋ごと。閉じても消えない）
const draftKey = (rid) => 'matane:quick:' + rid;
function loadDraft(rid) { try { return JSON.parse(localStorage.getItem(draftKey(rid)) || 'null'); } catch { return null; } }
function saveDraft(rid, d) { try { d?.text ? localStorage.setItem(draftKey(rid), JSON.stringify(d)) : localStorage.removeItem(draftKey(rid)); } catch { /* 入れられなくても動く */ } }
let lastMode = 'go';

function nextWd(from, wd) {
  let d = addDays(from, 1);
  for (let i = 0; i < 7; i++) { if (weekdayOf(d) === wd) return d; d = addDays(d, 1); }
  return d;
}

export function QuickAddSheet({ open, onClose, snap, init, onBook }) {
  const today = todayStr();
  const [mode, setMode] = useState('go');
  const [touched, setTouched] = useState(false);      // 自分で種類を選んだら、日にちを読んでも勝手に切りかえない
  const [text, setText] = useState('');
  const [date, setDate] = useState('');                // チップや日付で選んだ日（文から読んだ日より優先）
  const [club, setClub] = useState(false);
  const [picked, setPicked] = useState([]);            // やりたいことリストから選んだもの（会う日）
  const [merge, setMerge] = useState(true);            // 同じ日の予定に足す
  const [place, setPlace] = useState(null);            // マップのリンクから読んだ場所
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState([]);
  const inputRef = useRef(null);
  const resolved = useRef(null);

  useEffect(() => {
    if (!open) return;
    const d = init?.text || init?.url ? null : loadDraft(snap.id);
    const m = init?.mode ?? d?.mode ?? lastMode;
    setMode(m === 'book' ? 'go' : m);
    setTouched(!!init?.mode);
    setText(init?.text ? [init.text, init.url].filter(Boolean).join(' ') : init?.url ?? d?.text ?? '');
    setDate(init?.date ?? '');
    setClub(false); setPicked([]); setMerge(true); setPlace(null); setAdded([]);
    resolved.current = null;
    setTimeout(() => inputRef.current?.focus(), 60);
  }, [open]);
  useEffect(() => { if (open) saveDraft(snap.id, { mode, text }); }, [text, mode, open]);

  const { url, rest } = splitUrl(text);
  const dt = useMemo(() => extractDate(rest, today), [rest, today]);
  // 日にちが書かれていたら「会う日」へ（自分で種類を選んだときはそのまま）
  useEffect(() => { if (dt.date && !touched && mode !== 'plan') setMode('plan'); }, [dt.date]);
  // マップのリンクなら場所を読む
  useEffect(() => {
    const link = isMapsLink(url);
    if (!link || resolved.current === link) return;
    resolved.current = link;
    setBusy(true);
    resolveMapsLink(snap.id, link)
      .then((p) => { if (p) { setPlace(p); if (!touched && mode !== 'plan') setMode('go'); } else toast('リンクから場所を読み取れませんでした'); })
      .catch(() => { toast('リンクを開けませんでした。電波を確かめてください'); resolved.current = null; })
      .finally(() => setBusy(false));
  }, [url]);

  const isPlan = mode === 'plan';
  const theDate = date || dt.date || '';
  const body = (isPlan ? (date ? rest : dt.rest) : rest).trim();
  const title = body || place?.name || '';
  const sameDay = isPlan && theDate ? snap.plans.filter((p) => p.date === theDate) : [];
  const target = sameDay.find((p) => !p.bookClub) ?? sameDay[0] ?? null;

  // 似たものがもうある（やりたいこと）
  const similar = useMemo(() => {
    if (isPlan) return null;
    const t = fold(title);
    if (t.length < 3) return null;
    return snap.wishes.find((x) => { const f = fold(x.title); return f === t || (f.length >= 3 && (f.includes(t) || t.includes(f))); }) ?? null;
  }, [title, snap.wishes, isPlan]);

  // 会う日：やりたいことリストからの候補
  const sugs = useMemo(() => {
    if (!isPlan) return [];
    const q = fold(body);
    const chosen = new Set(picked);
    const open = snap.wishes.filter((w) => !w.doneAt && !chosen.has(w.id));
    if (q) return open.filter((w) => fold([w.title, w.area, w.place?.name].join(' ')).includes(q)).slice(0, 6);
    const g = groupWishes(open, { likes: snap.likes, memberCount: snap.members.length, today });
    return [...g.now, ...g.anytime].sort((a, b) => (b.both ? 1 : 0) - (a.both ? 1 : 0)).slice(0, 6).map((x) => x.w);
  }, [isPlan, body, picked, snap.wishes]);

  const canSave = isPlan ? !!theDate : !!title;
  const pickMode = (m) => {
    if (m === 'book') { onClose(); onBook?.(); return; }
    setMode(m); setTouched(true); lastMode = m;
    inputRef.current?.focus();
  };

  // 候補をタップ：選んだものに入れて、探すために打った言葉は消す（読み取った日にちは残す）
  function pickSug(w) {
    setPicked([...picked, w.id]);
    if (body && fold(w.title).includes(fold(body))) {
      if (!date && dt.date) setDate(dt.date);
      setText('');
    }
    inputRef.current?.focus();
  }

  function remember(label, onUndo, path) {
    setAdded((a) => [{ id: newId('a'), label, onUndo, path }, ...a].slice(0, 5));
  }

  function save() {
    if (!canSave) { if (isPlan) toast('日にちを選んでね（「明日」「12/20」と書いてもOK）'); return; }
    if (isPlan) {
      const todos = linkTodos([
        ...picked.map((wid) => ({ id: newId('t'), text: snap.wishById.get(wid)?.title ?? '', wishId: wid })),
        ...(body ? [{ id: newId('t'), text: body, wishId: null }] : []),
      ], snap.wishes);
      if (target && merge) {
        const prev = getItem(snap.id, target.id);
        const have = new Set((prev.todos ?? []).map((t) => t.wishId).filter(Boolean));
        const next = { ...prev, todos: [...(prev.todos ?? []), ...todos.filter((t) => !t.wishId || !have.has(t.wishId))] };
        if (club && !prev.bookClub) { next.bookClub = true; next.bookId = bookForNewClub(snap.books, snap.plans, today, prev.id)?.id ?? null; }
        saveItem(snap.id, next);
        remember(`${fmtDate(theDate)}に「${todos.map((t) => t.text).join('・') || '読書会'}」を足した`,
          () => { const cur = getItem(snap.id, target.id); if (cur) saveItem(snap.id, { ...cur, todos: prev.todos ?? [], bookClub: prev.bookClub, bookId: prev.bookId ?? null }); },
          `/r/${snap.id}/p/${target.id}`);
      } else {
        const b = club ? bookForNewClub(snap.books, snap.plans, today) : null;
        const saved = saveItem(snap.id, {
          kind: 'plan', date: theDate, endDate: null, time: null, title: null, place: null, memo: null,
          bookClub: club, bookId: b?.id ?? null, todos,
        });
        remember(`${fmtDate(theDate)}に会う日を入れた${todos.length ? `（${todos.map((t) => t.text).join('・')}）` : ''}`,
          () => deleteItem(snap.id, saved.id), `/r/${snap.id}/p/${saved.id}`);
      }
    } else {
      const saved = saveItem(snap.id, {
        kind: 'wish', type: mode, title,
        area: place ? [place.name, place.where].filter(Boolean).join('（') + (place.where ? '）' : '') : null,
        place: place ?? null, url: url || null, memo: null, seasons: [], until: null, emoji: null,
      });
      remember(`${guessEmoji(title, mode)} 「${title}」をリストに入れた`, () => deleteItem(snap.id, saved.id), `/r/${snap.id}/w/${saved.id}`);
    }
    setText(''); setPicked([]); setPlace(null); setClub(false); resolved.current = null;
    if (!init?.date) setDate('');
    saveDraft(snap.id, null);
    inputRef.current?.focus();
  }

  function more() {
    const q = new URLSearchParams();
    if (isPlan) {
      if (theDate) q.set('date', theDate);
      if (body) q.set('todo', body);
      if (picked[0]) q.set('wish', picked.join(','));
      if (club) q.set('club', '1');
    } else {
      q.set('type', mode);
      if (title) q.set('title', title);
      if (url) q.set('url', url);
    }
    saveDraft(snap.id, null);
    onClose();
    go(`/r/${snap.id}/${isPlan ? 'p' : 'w'}/new?${q}`);
  }
  async function paste() {
    try {
      const t = (await navigator.clipboard.readText()).trim();
      if (!t) { toast('コピーしたものがありません'); return; }
      setText((cur) => (cur.trim() ? cur.trim() + ' ' : '') + t);
      inputRef.current?.focus();
    } catch { toast('貼り付けできませんでした。入力欄を長押しして貼ってください'); }
  }

  const sat = nextWd(today, 6), sun = nextWd(today, 0);
  const dateChips = [['今日', today], ['明日', addDays(today, 1)], ['土曜', sat], ['日曜', sun]];

  return html`<${Sheet} open=${open} onClose=${onClose} title="ひとこと追加">
    <div class="qa-modes" role="radiogroup" aria-label="なにを追加する？">
      ${MODES.map((m) => html`<button key=${m.id} type="button" role="radio" aria-checked=${mode === m.id}
        class=${'chip' + (mode === m.id ? ' on' : '')} onClick=${() => pickMode(m.id)}>${m.label}</button>`)}
    </div>

    <div class="row" style=${{ marginTop: '10px', alignItems: 'stretch', gap: '8px' }}>
      <input ref=${inputRef} class="input title-input grow" value=${text} aria-label="ひとこと"
        enterkeyhint="done" placeholder=${PH[mode] ?? PH.go}
        onInput=${(e) => setText(e.target.value)}
        onKeyDown=${(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } }} />
      <button class="btn soft" type="button" onClick=${paste} aria-label="コピーしたものを貼る" style=${{ flex: 'none', padding: '0 12px' }}><${Icon} name="copy" /></button>
    </div>

    ${busy ? html`<div class="tiny muted" style=${{ marginTop: '6px' }}>📍 Googleマップのリンクから場所を読み取っています…</div>` : null}
    ${place && !isPlan ? html`<div class="place-sugs"><span class="place-sug"><${Icon} name="mapPin" size=${14} /><span class="n">${place.name}</span>${place.where ? html`<span class="w">${place.where}</span>` : null}</span></div>` : null}

    ${isPlan ? html`<div class="qa-plan">
      <div class="chips" style=${{ marginTop: '10px' }}>
        ${dateChips.map(([l, d]) => html`<button key=${l} type="button" class=${'chip' + (theDate === d ? ' on' : '')} onClick=${() => setDate(theDate === d && date ? '' : d)}>
          ${l}<span class="num" style=${{ opacity: 0.7 }}>${fmtDate(d, { weekday: false })}</span></button>`)}
        <label class=${'chip' + (theDate && !dateChips.some(([, d]) => d === theDate) ? ' on' : '')} style=${{ position: 'relative' }}>
          <${Icon} name="calendar" size=${16} />${theDate && !dateChips.some(([, d]) => d === theDate) ? fmtDate(theDate) : 'ほかの日'}
          <input type="date" class="qa-date-input" value=${theDate} aria-label="日にちを選ぶ" onInput=${(e) => setDate(e.target.value)} />
        </label>
      </div>
      <div class="small bold" style=${{ marginTop: '8px', color: theDate ? 'var(--ink)' : 'var(--ink-3)' }}>
        ${theDate ? `📅 ${fmtLong(theDate)}${dt.date && !date ? '（書いた言葉から読み取り）' : ''}` : '日にちを選ぶか、「明日」「12/20」のように書いてね'}
      </div>

      ${target ? html`<div class="note accent" style=${{ marginTop: '8px' }}>
        <${Icon} name="info" size=${18} />
        <div class="grow">この日はもう「${planTitle(target, snap)}」が入っています。<br />
          <label class="row" style=${{ gap: '6px', marginTop: '4px', fontWeight: 700 }}>
            <input type="checkbox" checked=${merge} onChange=${(e) => setMerge(e.target.checked)} />その予定に「やること」として足す
          </label></div>
      </div>` : null}

      ${picked.length ? html`<div class="chips" style=${{ marginTop: '8px' }}>
        ${picked.map((wid) => { const w = snap.wishById.get(wid); return html`<button key=${wid} type="button" class="chip on" onClick=${() => setPicked(picked.filter((x) => x !== wid))}>${wishEmoji(w)} ${w?.title}<${Icon} name="close" size=${14} /></button>`; })}
      </div>` : null}
      ${sugs.length ? html`<div style=${{ marginTop: '10px' }}>
        <div class="tiny faint" style=${{ marginBottom: '4px' }}>${body ? 'やりたいことリストにあるもの（タップで入れる）' : 'やりたいことリストから入れる'}</div>
        <div class="chips">
          ${sugs.map((w) => html`<button key=${w.id} type="button" class="chip dashed" onClick=${() => pickSug(w)}>${wishEmoji(w)} ${w.title}</button>`)}
        </div>
      </div>` : null}
      ${!target?.bookClub ? html`<button type="button" class=${'chip' + (club ? ' on' : '')} style=${{ marginTop: '10px', ...(club ? { background: 'var(--book)', borderColor: 'var(--book)' } : {}) }} onClick=${() => setClub(!club)} aria-pressed=${club}>📚 読書会もする</button>` : null}
    </div>` : null}

    ${similar ? html`<div class="note accent" style=${{ marginTop: '10px', fontSize: '12.5px' }}>
      <${Icon} name="info" size=${18} />
      <div class="grow">似たものがもうあります：<b>${wishEmoji(similar)} ${similar.title}</b>
        <button class="link-btn" onClick=${() => { onClose(); go(`/r/${snap.id}/w/${similar.id}`); }}>そちらを見る</button></div>
    </div>` : null}

    <div class="row" style=${{ gap: '8px', marginTop: '14px' }}>
      <button class="btn ghost" type="button" onClick=${more} style=${{ flex: 'none' }}>くわしく</button>
      <button class="btn primary grow" type="button" disabled=${!canSave} onClick=${save}>
        <${Icon} name="plus" />${isPlan ? (target && merge ? `${theDate ? fmtDate(theDate) : ''}に足す` : theDate ? `${fmtDate(theDate)}に会う` : '日にちを選んでね') : '追加する'}
      </button>
    </div>

    ${added.length ? html`<div class="qa-added" aria-live="polite">
      ${added.map((a) => html`<div class="row" key=${a.id}>
        <span class="grow small">✓ ${a.label}</span>
        <button class="link-btn" onClick=${() => { onClose(); go(a.path); }}>見る</button>
        <button class="link-btn" onClick=${() => { a.onUndo(); setAdded(added.filter((x) => x.id !== a.id)); toast('取り消しました'); }}>取り消す</button>
      </div>`)}
      <div class="tiny faint" style=${{ marginTop: '4px' }}>続けて書けます。終わったら ✕ で閉じてね</div>
    </div>` : html`<div class="tiny faint" style=${{ marginTop: '10px', lineHeight: 1.7 }}>
      Enter でそのまま追加。日にちを書くと会う日に、マップのリンクを貼ると場所つきで入ります。</div>`}
  <//>`;
}
