// 部屋のデータから「今なにを見せるか」を決める純粋な関数（tests.html でテスト）
import { todayStr, diffDays, seasonOfDate, daysUntilSeason, monthKey, SEASONS, seasonById } from './dates.js';

export const URGENT_DAYS = 30;   // 期限がこの日数以内なら「もうすぐ終わる」
export const SOON_DAYS = 45;     // 季節がこの日数以内に始まるなら「もうすぐ」

// ---------------------------------------------------------------------
// やりたいこと：いつやるのがいいか
//   now      … 今がちょうどいい（今の季節 or 期限が近い）
//   anytime  … いつでも
//   later    … 季節待ち（rank が小さいほど早く来る）
//   expired  … 期限切れ
//   done     … やった
// ---------------------------------------------------------------------
export function wishTiming(w, today = todayStr()) {
  if (w.doneAt) return { group: 'done', rank: 0 };
  const seasons = w.seasons ?? [];
  const left = w.until ? diffDays(today, w.until) : null;
  if (left != null && left < 0) return { group: 'expired', rank: -left };
  const cur = seasonOfDate(today);
  if (left != null && left <= URGENT_DAYS) return { group: 'now', rank: left, urgent: true, left };
  if (seasons.includes(cur)) return { group: 'now', rank: 100, left };
  if (!seasons.length) return { group: 'anytime', rank: 0, left };
  const wait = Math.min(...seasons.map((s) => daysUntilSeason(s, today)));
  const next = seasons.slice().sort((a, b) => daysUntilSeason(a, today) - daysUntilSeason(b, today))[0];
  return { group: 'later', rank: wait, wait, next, soon: wait <= SOON_DAYS, left };
}

export function seasonLabel(seasons) {
  if (!seasons?.length) return 'いつでも';
  return SEASONS.filter((s) => seasons.includes(s.id)).map((s) => s.label).join('・');
}

// 誰が「行きたい／やりたい」と言っているか（追加した人＋「私も」を押した人）
export function wantersOf(w, likes) {
  const set = new Set();
  if (w.createdBy) set.add(w.createdBy);
  for (const l of likes) if (l.wishId === w.id && !l.deleted) set.add(l.memberId);
  return set;
}

// やりたいことを並べる（グループごと・グループ内の順番つき）
export function groupWishes(wishes, { likes = [], memberCount = 2, today = todayStr() } = {}) {
  const groups = { now: [], anytime: [], later: [], expired: [], done: [] };
  for (const w of wishes) {
    const t = wishTiming(w, today);
    const wanters = wantersOf(w, likes);
    groups[t.group].push({ w, t, both: memberCount >= 2 && wanters.size >= memberCount, wanters });
  }
  const newer = (a, b) => String(b.w.createdAt ?? '').localeCompare(String(a.w.createdAt ?? ''));
  const bothFirst = (a, b) => (b.both ? 1 : 0) - (a.both ? 1 : 0);
  groups.now.sort((a, b) => (a.t.rank - b.t.rank) || bothFirst(a, b) || newer(a, b));
  groups.anytime.sort((a, b) => bothFirst(a, b) || newer(a, b));
  groups.later.sort((a, b) => (a.t.rank - b.t.rank) || bothFirst(a, b) || newer(a, b));
  groups.expired.sort((a, b) => a.t.rank - b.t.rank);
  groups.done.sort((a, b) => String(b.w.doneAt).localeCompare(String(a.w.doneAt)) || newer(a, b));
  return groups;
}

// ---------------------------------------------------------------------
// 会う日
// ---------------------------------------------------------------------
export const planEnd = (p) => p.endDate && p.endDate > p.date ? p.endDate : p.date;
const byDate = (a, b) => a.date.localeCompare(b.date) || String(a.time ?? '').localeCompare(String(b.time ?? ''));

export function upcomingPlans(plans, today = todayStr()) {
  return plans.filter((p) => planEnd(p) >= today).sort(byDate);
}
export function pastPlans(plans, today = todayStr()) {
  return plans.filter((p) => planEnd(p) < today).sort((a, b) => byDate(b, a));
}
// 終わったけど、まだ「どうだった？」に答えていない日（60日以内）
export function plansToReview(plans, today = todayStr()) {
  return pastPlans(plans, today).filter((p) => !p.reviewed && diffDays(planEnd(p), today) <= 60);
}
// 今月の読書会（予定も含む）。同じ日・同じ本の重複は1回と数える
export function bookClubsInMonth(plans, month /* 'YYYY-MM' */) {
  const seen = new Set();
  return plans.filter((p) => p.bookClub && monthKey(p.date) === month).sort(byDate).filter((p) => {
    const k = p.bookId ? `${p.date}|${p.bookId}` : p.id;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
// やりたいことが入っている、これからの日
export function plansWithWish(plans, wishId, today = todayStr()) {
  return upcomingPlans(plans, today).filter((p) => (p.todos ?? []).some((t) => t.wishId === wishId));
}

// ---------------------------------------------------------------------
// 読書会の本
// ---------------------------------------------------------------------
export function bookQueue(books) {
  const done = books.filter((b) => b.doneAt).sort((a, b) => a.doneAt.localeCompare(b.doneAt) || (a.order ?? 0) - (b.order ?? 0));
  const queue = books.filter((b) => !b.doneAt).sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  const no = new Map([...done, ...queue].map((b, i) => [b.id, i + 1]));   // 第◯回
  return { done, queue, next: queue[0] ?? null, afterNext: queue[1] ?? null, no };
}

// 読書会の日が過ぎたら、その本は「語り終えた本」に（ボタンを押し忘れても進む）。
//   これからの日が別にあるとき・「まだ語っていない」に戻した日（reopenedAt）より前の会は数えない。
//   保存はしない（_autoDone は保存時に捨てられる）。押したときは doneAt がそのまま残る。
export function withAutoDone(books, plans, today = todayStr()) {
  const past = new Map();     // bookId -> いちばん最近の終わった会の日
  const ahead = new Set();
  for (const p of plans) {
    if (!p.bookClub || !p.bookId || p.deleted) continue;
    if (planEnd(p) >= today) ahead.add(p.bookId);
    else if (!past.has(p.bookId) || past.get(p.bookId) < p.date) past.set(p.bookId, p.date);
  }
  return books.map((b) => {
    if (b.doneAt || ahead.has(b.id) || !past.has(b.id)) return b;
    const d = past.get(b.id);
    if (b.reopenedAt && d < b.reopenedAt) return b;
    return { ...b, doneAt: d, _autoDone: true };
  });
}

// 次に本を選ぶ人：いちばん最近追加された本を選んだ人ではないほう（交代制）
export function nextPicker(books, members) {
  if (members.length < 2) return members[0]?.id ?? null;
  const last = books.slice().sort((a, b) => (b.order ?? 0) - (a.order ?? 0))[0];
  if (!last?.pickedBy) return null;
  const others = members.filter((m) => m.id !== last.pickedBy);
  return others[0]?.id ?? null;
}

// まだ「これからの読書会の日」に割り当てられていない、いちばん先の本
export function bookForNewClub(books, plans, today = todayStr(), exceptPlanId = null) {
  const { queue } = bookQueue(books);
  const taken = new Set(upcomingPlans(plans, today).filter((p) => p.bookClub && p.bookId && p.id !== exceptPlanId).map((p) => p.bookId));
  return queue.find((b) => !taken.has(b.id)) ?? null;
}

// その本を語る日（これからの日を優先、なければ最後に割り当てられた日）
export function planForBook(plans, bookId, today = todayStr()) {
  const list = plans.filter((p) => p.bookClub && p.bookId === bookId);
  return upcomingPlans(list, today)[0] ?? pastPlans(list, today)[0] ?? null;
}

// 「この日」の見出し（タイトルが無ければ、やることから作る）
export function planTitle(p, { wishById, bookById } = {}) {
  if (p.title?.trim()) return p.title.trim();
  const parts = [];
  if (p.bookClub) parts.push('読書会');
  for (const t of p.todos ?? []) {
    const w = t.wishId ? wishById?.get(t.wishId) : null;
    parts.push(w?.title ?? t.text);
  }
  if (!parts.length) return '会う日';
  return parts.slice(0, 2).join('・') + (parts.length > 2 ? ` ほか${parts.length - 2}件` : '');
}

export { seasonById };

// ---------------------------------------------------------------------
// やりたいこと：会う日の「やること」に入れて、その日が過ぎたら「やった」に（押し忘れても進む）
//   「まだ」に戻した日（reopenedAt）より前の日は数えない。保存はしない（_autoDone は保存時に捨てられる）
// ---------------------------------------------------------------------
export function withAutoDoneWishes(wishes, plans, today = todayStr()) {
  const last = new Map();   // wishId -> いちばん最近の終わった日の予定
  for (const p of plans) {
    if (p.deleted || planEnd(p) >= today) continue;
    for (const t of p.todos ?? []) {
      if (!t.wishId) continue;
      const cur = last.get(t.wishId);
      if (!cur || cur.date < p.date) last.set(t.wishId, p);
    }
  }
  return wishes.map((w) => {
    const p = last.get(w.id);
    if (w.doneAt || !p) return w;
    if (w.reopenedAt && p.date < w.reopenedAt) return w;
    return { ...w, doneAt: p.date, donePlanId: p.id, _autoDone: true };
  });
}

// 自由に書いた「やること」が、やりたいことリストのどれかと同じなら、それとつなぐ
const foldKey = (s) => String(s ?? '').normalize('NFKC').toLowerCase()
  .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
  .replace(/[\s　。、！!？?・「」『』]+/g, '');
export function matchWish(text, wishes) {
  const k = foldKey(text);
  if (k.length < 2) return null;
  return wishes.find((w) => !w.doneAt && foldKey(w.title) === k) ?? null;
}
export function linkTodos(todos, wishes) {
  return (todos ?? []).map((t) => {
    if (t.wishId || !t.text) return t;
    const w = matchWish(t.text, wishes);
    return w ? { ...t, wishId: w.id, text: w.title } : t;
  });
}

// ---------------------------------------------------------------------
// ひとこと入力から日にちを読む：「明日 ランチ」「12/20 映画」「土曜にカフェ」「来週の金曜 飲み」
//   返り値 { date: 'YYYY-MM-DD' | null, rest: 日にちを取ったあとの言葉 }
// ---------------------------------------------------------------------
const WD_JA = { 日: 0, 月: 1, 火: 2, 水: 3, 木: 4, 金: 5, 土: 6 };
function pad(n) { return String(n).padStart(2, '0'); }
function ymd(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function nextWd(today, wd, { nextWeek = false, thisWeek = false } = {}) {
  const [y, m, d] = today.split('-').map(Number);
  const base = new Date(y, m - 1, d);
  const cur = base.getDay();
  let add = (wd - cur + 7) % 7;
  if (nextWeek) {
    // 来週＝次の月曜から始まる週
    const toMon = ((1 - cur + 7) % 7) || 7;
    add = toMon + ((wd + 6) % 7);
  } else if (!thisWeek && add === 0) add = 7;
  base.setDate(base.getDate() + add);
  return ymd(base);
}
export function extractDate(text, today = todayStr()) {
  const s = String(text ?? '');
  // 日にちの部分（start から len 文字）を抜いて、前後の「に・は」などを整える
  const cut = (start, len) => {
    const before = s.slice(0, start).replace(/\s*(は|を|、|,)\s*$/, '');
    const after = s.slice(start + len).replace(/^\s*(に|は|で|の|、|,)(?=[^ぁ-ゖ]|$)/, '');
    return (before + ' ' + after).replace(/[\s　]+/g, ' ').trim();
  };
  const [ty, tm, td] = today.split('-').map(Number);
  const rel = [['今日', 0], ['きょう', 0], ['明日', 1], ['あした', 1], ['明後日', 2], ['あさって', 2]];
  for (const [w, n] of rel) {
    const i = s.indexOf(w);
    if (i >= 0) {
      const d = new Date(ty, tm - 1, td + n);
      return { date: ymd(d), rest: cut(i, w.length) };
    }
  }
  // 12/20, 12月20日, 2027/1/5
  let m = s.match(/(?:(\d{4})[\/\-年])?\s*(\d{1,2})\s*[\/月]\s*(\d{1,2})\s*日?(?:\s*[（(]?[日月火水木金土][）)]?)?/);
  if (m) {
    const mo = Number(m[2]), da = Number(m[3]);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      let y = m[1] ? Number(m[1]) : ty;
      let d = new Date(y, mo - 1, da);
      if (!m[1] && ymd(d) < today && (tm - mo) >= 2) d = new Date(y + 1, mo - 1, da);   // 「1/5」と書いたら来年の1/5
      return { date: ymd(d), rest: cut(m.index, m[0].length) };
    }
  }
  // 来週の金曜・今週の土曜・次の日曜・土曜日・土曜
  m = s.match(/(来週|今週|次)?の?\s*([日月火水木金土])曜日?/);
  if (m) {
    const date = nextWd(today, WD_JA[m[2]], { nextWeek: m[1] === '来週', thisWeek: m[1] === '今週' });
    return { date, rest: cut(m.index, m[0].length) };
  }
  // 20日（今月。過ぎていたら来月）
  m = s.match(/(^|[\s　])(\d{1,2})日(?![間目])/);
  if (m) {
    const da = Number(m[2]);
    if (da >= 1 && da <= 31) {
      let d = new Date(ty, tm - 1, da);
      if (ymd(d) < today) d = new Date(ty, tm, da);
      return { date: ymd(d), rest: cut(m.index + m[1].length, m[0].length - m[1].length) };
    }
  }
  return { date: null, rest: s.trim() };
}

// 文の中のリンクを取り出す
export function splitUrl(text) {
  const m = String(text ?? '').match(/https?:\/\/[^\s　]+/);
  if (!m) return { url: null, rest: String(text ?? '').trim() };
  return { url: m[0], rest: String(text).replace(m[0], ' ').replace(/[\s　]+/g, ' ').trim() };
}
