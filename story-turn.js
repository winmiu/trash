import { auditText, briefVerdict, checkInstructions, checkVerdict, floorDice } from './scene-check.js';

const floorOutcomeRule = '逐项目标成功须达成，失败不得变相达成，同楼不得抵消；续写沿用，挽回等下条玩家消息。篇幅、文风、格式与其余剧情依主预设，正文隐藏检定。';

// In an exponential race the smallest clock wins with probability w_i / sum(w).
// Scaling a clock by 1/factor implements the new weight using the same random draw.
export function storyPool(rows, prefix, random) {
    const items = rows.filter(r => r.enabled && r.weight > 0 && r.name.trim()).map((r, i) => ({
        code:prefix + (i + 1), id:r.id, name:r.name, note:r.note, weight:r.weight,
    }));
    const ranks = [];
    for (const row of items) {
        const u = Math.max(Number.EPSILON, 1 - random());
        const clock = -Math.log(u) / row.weight;
        for (const [sign, factor] of [['+', 2], ['', 1], ['-', 0.5]]) {
            ranks.push({ code:sign + row.code, score:clock / factor });
        }
    }
    return { items, order:ranks.sort((a,b) => a.score - b.score).map(r=>r.code) };
}


function describe(pool, omittedNotes, judge) {
    const rank = new Map(pool.order.map((code, i) => [code, i + 1]));
    const customNotes = pool.items.filter(r => r.note && !omittedNotes?.has(r.note)).length;
    const limit = Math.floor(320 / Math.max(1, customNotes));
    return pool.items.map(row => {
        const note = row.note && !omittedNotes?.has(row.note) ? '（' + (row.note.length > limit ? row.note.slice(0,limit-1) + '…' : row.note) + '）' : '';
        return row.code + '=' + row.name + note + (judge ? '' : '[' + ['+', '', '-'].map(s => rank.get(s + row.code)).join('/') + ']');
    }).join(' ');
}

const sceneRules = '只判本楼实际尝试且有悬念的动作及对象，依剧情先后每项取下一骰，可零项；不挑点、不凑事件，余骰弃，耗尽暂缓。闲聊/既定事实略过；行看任务、专长工具，战看双方能力状态人数，无数值用已知表现。';

export function judgePrompt(turn, omittedNotes) {
    const lines = [
        '【公平骰·独立裁判】最多' + floorDice(turn).length + '骰。' + sceneRules,
        '只列条件，每项一行：行|难度|临场|*|目标／依据；战|世界|强弱|临场|敌人数|*|目标／依据；略|事实 或 缓|事实。',
        '有前提时在行首写 ?1成: 或 ?1败:（1指所列第1个行/战），条件未满足不耗骰。',
        '难度=很容易/容易/一般/困难/极难/客观不可能；世界=现实/一般/严格阶位；强弱=明显劣势/劣势/相当/优势/明显优势；临场=不利/中性/有利。目标与依据各一短语。',
    ];
    if (turn.events.items.length) lines.push('转场看时地未完事务：事|调整|*|事实 ' + describe(turn.events, omittedNotes, true));
    if (turn.reactions.items.length) lines.push('NPC未决看动机代价：人|调整|*|事实 ' + describe(turn.reactions, omittedNotes, true));
    if (turn.events.items.length || turn.reactions.items.length) lines.push('事/人不占骰；调整填0或空格分隔的+/-/!编号（加倍/减半/排除）。');
    return lines.join('\n');
}

export function storyPrompt(turn, omittedNotes) {
    if (turn.verdict?.length) {
        const verdict = '【公平骰·本楼裁定】动笔前沿用：' + turn.verdict.map(briefVerdict).join('；');
        if (!auditText(turn.verdict)) return verdict + ' 依主预设写故事。';
        return verdict + '（点数/阈值）本楼不补判。' + floorOutcomeRule;
    }
    const lines = [
        '【公平骰】动笔前完成本楼判定，再按主预设写正文。' + sceneRules, checkInstructions(floorDice(turn)),
    ];
    if (turn.events.items.length) lines.push('事：自然转场按时地、未完事务。' + describe(turn.events, omittedNotes, false));
    if (turn.reactions.items.length) lines.push('人：未决NPC选择按动机、关系和代价。' + describe(turn.reactions, omittedNotes, false));
    if (turn.events.items.length || turn.reactions.items.length) {
        lines.push('事/人可略，不占骰。每项取[合适/平常/不合适]名次，选组内最小。事或人|调整|选中编号(全排除填0)|事实；调整用+/-/!编号（加倍/减半/排除），空填0。');
    }
    lines.push('行|难度|临场|成或败|目标／依据；战|世界|强弱|临场|敌人数|成或败|目标／依据；略|事实 或 缓|事实。只写已触发项。');
    lines.push(floorOutcomeRule + '末附 <!--FD-' + turn.token + ' 裁定行 -->。');
    return lines.join('\n');
}

function poolVerdict(pool, fields, resolveLocally) {
    const [kind, changes, pick, fact] = fields;
    if (!pool.items.length || fields.length !== 4) return null;
    const factors = new Map(pool.items.map(item => [item.code, '']));
    const seen = new Set();
    for (const change of changes === '0' ? [] : changes.split(/\s+/)) {
        const code = change.slice(1), sign = change[0];
        if (!'+-!'.includes(sign) || !factors.has(code) || seen.has(code)) return null;
        seen.add(code);
        factors.set(code, sign);
    }
    const eligible = new Map();
    const adjusted = [];
    for (const item of pool.items) {
        const sign = factors.get(item.code);
        if (sign !== '!') eligible.set(sign + item.code, item);
        if (sign) adjusted.push(item.name + ({'+':'×2','-':'×0.5','!':'排除'})[sign]);
    }
    const chosen = eligible.get(pool.order.find(ticket => eligible.has(ticket)));
    if (!(resolveLocally && pick === '*') && pick !== (chosen?.code ?? '0')) return null;
    return (kind === '事' ? '事件' : 'NPC 反应') + ' · ' + fact + '。' + (chosen?.name ?? '全部排除，跳过') + '。' + (adjusted.join('、') || '沿用基础权重') + '。';
}

export function confirmVerdict(turn, record, resolveLocally = false) {
    const dice = floorDice(turn);
    if (typeof record !== 'string' || !record || record.length > 1400 + (dice.length - 1) * 220) return null;
    const rows = record.split(/[；;\n]+/).map(row => row.trim()).filter(Boolean);
    if (!rows.length || rows.length > dice.length * (resolveLocally ? 2 : 1) + 3) return null;
    const used = new Set(), summaries = [];
    const planned = [];
    let cursor = 0;
    for (const row of rows) {
        const gate = resolveLocally && /^\?([1-9]\d?)(成|败)[:：]\s*/u.exec(row);
        const fields = (gate ? row.slice(gate[0].length) : row).split(/[|｜]/).map(s => s.trim());
        const kind = fields[0];
        const fact = fields.at(-1).replace(/[。.!！]+$/u, '').trim();
        if (!fact || fact.length > 140 || /[<>]|风险[：:]|(?:成功|失败)(?:则|的话会|后将)/u.test(fact)) return null;
        fields[fields.length - 1] = fact;
        let summary;
        if (gate) {
            const prior = Number(gate[1]) - 1;
            if ((kind !== '行' && kind !== '战') || prior >= planned.length) return null;
            if (planned[prior] !== gate[2]) {
                planned.push(null);
                continue;
            }
        }
        if (kind === '行' || kind === '战') {
            if (cursor >= dice.length) return null;
            summary = checkVerdict(fields, dice[cursor++], resolveLocally);
            if (summary && resolveLocally) planned.push(summary.endsWith('，成功。') ? '成' : '败');
        } else {
            if (used.has(kind)) return null;
            used.add(kind);
        }
        if (kind === '事' || kind === '人') summary = poolVerdict(kind === '事' ? turn.events : turn.reactions, fields, resolveLocally);
        if (fields.length === 2 && (kind === '缓' || (kind === '略' && rows.length === 1))) {
            summary = (kind === '略' ? '本轮无需判定' : '暂缓判定') + ' · ' + fact + '。';
        }
        if (!summary) return null;
        summaries.push(summary);
    }
    return summaries;
}

export function readRecord(text, token) {
    if (typeof text !== 'string' || !token) return null;
    const marker = '<!--FD-' + token;
    const start = text.indexOf(marker);
    if (start < 0 || !/\s/.test(text.charAt(start + marker.length))) return null;
    const end = text.indexOf('-->', start + marker.length);
    if (end < 0 || text.slice(start + marker.length, end).includes('<!--')) return null;
    const before = text.slice(0, start);
    const after = text.slice(end + 3).replace(/^[ \t]*\r?\n/, '');
    return {body:before + after, record:text.slice(start + marker.length, end).trim()};
}

// A wrong reported threshold can still be audited if the actual check conditions are complete.
export function disputedCheck(turn, record) {
    const dice = floorDice(turn);
    if (typeof record !== 'string' || record.length > 1400 + (dice.length - 1) * 220) return '';
    const checks = record.split(/[；;\n]+/).map(row => row.trim().split(/[|｜]/).map(s => s.trim()))
        .filter(fields => fields[0] === '行' || fields[0] === '战');
    if (checks.length > dice.length) return '裁定项超过本楼骰数上限，整组未确认。';
    const errors = [];
    checks.forEach((fields, i) => {
        if (fields.length !== (fields[0] === '战' ? 7 : 5)) return;
        const single = {die:dice[i]};
        if (confirmVerdict(single, fields.join('|'))) return;
        fields[fields.length - 2] = '*';
        const summary = auditText(confirmVerdict(single,fields.join('|'),true));
        if (summary) errors.push('#' + (i + 1) + ' ' + summary);
    });
    return errors.length ? '按模型所报条件复核：' + errors.join(' ') + ' 整组未确认。' : '';
}
