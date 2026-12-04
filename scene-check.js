import { COMBAT_PROFILES, DIFFICULTY, actionOdds, combatOdds } from './engine.js';

const RELATIVE = { '明显劣势':15, '劣势':35, '相当':50, '优势':65, '明显优势':85 };
const WORLDS = { urban:'现实', neutral:'一般', strict:'严格阶位' };
export const DEFAULT_DICE = 10;
export const MAX_DICE = 20;
export function floorDice(turn) {
    // An existing single-die floor keeps its original draw and confirmed outcome.
    return turn.dice ?? [turn.die];
}
export function compareRoll(die, chance) {
    return 'd100=' + die + '，成功阈值 ' + chance + '%，' + die + (die <= chance ? ' ≤ ' : ' > ') + chance + '，' + (die <= chance ? '成功' : '失败') + '。';
}

function savedCheck(line) {
    if (typeof line !== 'string' || !/^(行动|交锋) · /.test(line)) return null;
    const m = /d100=(\d{1,3})(?:，成功阈值 | \/ 阈值 )(\d{1,3})%，(?:\d+ [≤>] \d+，)?(成功|失败)。$/.exec(line);
    if (!m) return null;
    const die = Number(m[1]), chance = Number(m[2]);
    if (die < 1 || die > 100 || chance > 100 || (m[3] === '成功') !== (die <= chance)) return null;
    const fact = line.slice(5, m.index).replace(/。[^。]*。$/u, '').replace(/。$/, '');
    const goal = fact.split(/／|[，,]\s*依据[：:]/u)[0].replace(/^目标[：:]\s*/u, '').trim();
    return {kind:line.slice(0,2), goal:goal || fact, die, chance, outcome:m[3]};
}

export function auditText(verdict) {
    return (verdict ?? []).map(savedCheck).filter(Boolean)
        .map(c => c.kind + ' · ' + compareRoll(c.die,c.chance)).join('\n');
}

export function briefVerdict(line) {
    const c = savedCheck(line);
    if (!c) return line;
    return c.kind + '·' + c.goal + ' ' + c.die + '/' + c.chance + ' ' + c.outcome;
}

const difficulties = Object.fromEntries(Object.entries(DIFFICULTY).map(([key,d]) => [d.name,{key,value:d.base}]));
const modifiers = {'不利':-15,'中性':0,'有利':15};
const ordinals = '一 二 三 四 五 六 七 八 九 十 十一 十二 十三 十四 十五 十六 十七 十八 十九 二十'.split(' ');

export class RecordIssue extends Error {}
export function quoted(value) {
    const clean = String(value ?? '').replace(/[\r\n\t]/g,' ').slice(0,72);
    return clean ? '「' + clean + '」' : '空白';
}

function namedValue(raw, table, label) {
    const match = /^([^\d+\-()%]+?)(?:\(([+-]?\d+)%?\)|([+-]?\d+)%?)?$/.exec(raw.normalize('NFKC').replace(/\s+/g,''));
    if (!match || !Object.hasOwn(table,match[1])) throw new RecordIssue(label + '无法识别，收到' + quoted(raw) + '。可用值为' + Object.keys(table).join('、') + '。');
    const name = match[1], reported = match[2] ?? match[3], value = table[name].value ?? table[name];
    if (reported !== undefined && Number(reported) !== value) throw new RecordIssue(label + '「' + name + '」应为 ' + value + '，记录写了 ' + reported + '。');
    return name;
}

function verifyReported(raw, die, chance, ordinal, local) {
    const text = raw.normalize('NFKC').replace(/\s+/g,'');
    if (local && text === '*') return;
    // Validate every number the model supplied, including both copies of the threshold.
    const m = /^(?:(?:(?:成功)?阈值[:=]?)?(\d{1,3})%?,?)?(?:(?:取?第(\d+|[一二三四五六七八九十]+)(?:颗骰子?|骰子?))?d100=(\d{1,3})(<=|≤|>)(\d{1,3})%?,?)?(?:检定|判定)?(成功|失败|成|败|通过|未通过)$/i.exec(text);
    const calc = '本机复核：' + compareRoll(die,chance);
    if (!m) throw new RecordIssue('结果栏无法识别，收到' + quoted(raw) + '。' + calc);
    const [, threshold, nth, roll, op, target, outcome] = m;
    if (nth && (Number(nth) || ordinals.indexOf(nth)+1) !== ordinal) throw new RecordIssue('骰序不符，应取第 ' + ordinal + ' 颗，记录写了第' + nth + '颗。' + calc);
    if (roll !== undefined && Number(roll) !== die) throw new RecordIssue('骰点不符，记录写了 ' + roll + '。' + calc);
    for (const n of [threshold,target]) {
        if (n !== undefined && Number(n) !== chance) throw new RecordIssue('阈值不符，记录写了 ' + n + '%。' + calc);
    }
    if (op && ((op === '>') !== (die > chance))) throw new RecordIssue('比较符号不符，记录写了 ' + op + '。' + calc);
    const reportedSuccess = outcome.startsWith('成') || outcome === '通过';
    if (reportedSuccess !== (die <= chance)) throw new RecordIssue('成败不符，记录写了' + quoted(outcome) + '。' + calc);
}

export function checkVerdict(fields, die, resolveLocally, ordinal) {
    const combat = fields[0] === '战', required = combat ? 7 : 5;
    const shape = combat ? '战|世界|强弱|临场|敌人数|成败|目标或依据' : '行|难度|临场|成败|目标或依据';
    if (fields.length !== required && fields.length !== required-1) throw new RecordIssue('需要 ' + required + ' 栏，收到 ' + fields.length + ' 栏。格式为 ' + shape + '。');
    const base = namedValue(fields[combat?2:1], combat ? RELATIVE : difficulties, combat ? '相对强弱' : '行动难度');
    const state = namedValue(fields[combat?3:2], modifiers,'临场修正');
    const modifier = modifiers[state];
    let chance, conditions;
    if (combat) {
        const world = Object.keys(WORLDS).find(key => WORLDS[key] === fields[1]);
        if (!world) throw new RecordIssue('世界类型无法识别，收到' + quoted(fields[1]) + '。可用现实、一般、严格阶位。');
        const count = fields[4].normalize('NFKC').replace(/人$/,'');
        if (!/^(?:[1-9]\d?|100)$/.test(count)) throw new RecordIssue('敌人数应为 1～100，收到' + quoted(fields[4]) + '。');
        chance = combatOdds({relativeBase:RELATIVE[base],modifier,profile:COMBAT_PROFILES[world],opponentCount:Number(count)}).probability;
        conditions = [fields[1],base,'对手 ' + count + ' 人'].join('，');
    } else {
        chance = actionOdds({difficulty:difficulties[base].key,modifier}).probability;
        conditions = base;
    }
    verifyReported(fields[required-2],die,chance,ordinal,resolveLocally);
    if (!fields[required-1]) throw new RecordIssue(compareRoll(die,chance) + '数值已核对，缺少「目标或依据」，无法锁定是哪项行动。');
    return (combat ? '交锋' : '行动') + ' · ' + fields[required-1] + '。' + conditions + '，' + state + '（' + (modifier > 0 ? '+' : '') + modifier + '）。' + compareRoll(die,chance);
}

export function checkInstructions(dice) {
    const entries = Object.values(DIFFICULTY);
    return 'd100=' + dice + '。行：' + entries.map(d=>d.name).join('/') + '基值' + entries.map(d=>d.base).join('/') +
        '。战：明显劣势/劣势/相当/优势/明显优势=15/35/50/65/85；每多一敌按现实/一般/严格阶位扣17/13/19，最多扣75；敌3/5/10/50人起封顶40/22/7/1。临场不利/中性/有利加-15/0/15（先加再封顶），限1～99，客观不可能为0。骰≤阈值成。';
}
