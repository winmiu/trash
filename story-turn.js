import { auditText, briefVerdict, checkInstructions, checkVerdict, floorDice, quoted, RecordIssue } from './scene-check.js';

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
    if (!pool?.items?.length) throw new RecordIssue('本楼没有这一类可用候选。');
    if (fields.length !== 4) throw new RecordIssue('需填写分支、调整、选中编号、依据四栏，收到 ' + fields.length + ' 栏。');
    const factors = new Map(pool.items.map(item => [item.code, '']));
    const seen = new Set();
    for (const change of changes === '0' ? [] : changes.split(/\s+/)) {
        const code = change.slice(1), sign = change[0];
        if (!'+-!'.includes(sign) || !factors.has(code) || seen.has(code)) throw new RecordIssue('权重调整无效或重复，收到' + quoted(change) + '。');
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
    if (!(resolveLocally && pick === '*') && pick !== (chosen?.code ?? '0')) throw new RecordIssue('选中编号不符，记录写了' + quoted(pick) + '，按本楼权重应为 ' + (chosen?.code ?? '0') + '。');
    return (kind === '事' ? '事件' : 'NPC 反应') + ' · ' + fact + '。' + (chosen?.name ?? '全部排除，跳过') + '。' + (adjusted.join('、') || '沿用基础权重') + '。';
}

const skipExtras = /^事\s*[／/]\s*人(?:按剧情自然推进)?(?:略过|跳过)[。.]?$/u;
const kinds = {行:'行动',战:'交锋',事:'事件',人:'NPC 反应',略:'无需判定',缓:'暂缓判定'};
const aliases = {行动:'行',交锋:'战',战斗:'战',事件:'事',NPC反应:'人'};

// A labelled, complete receipt: no inference from narrative or surrounding model prose.
function receiptParts(row) {
    if (row.length > 600) return null;
    const m = /^(?:[-*]\s*)?(?:\*\*)?公平骰(?:检定|判定)(?:\*\*)?\s*[：:]\s*([^<>|｜\r\n]{1,140}?)[（(]((?:行|战)[|｜][^\r\n]{1,280})[)）][。.]?\s*(.*)$/u.exec(row);
    if (!m || (m[3] && !skipExtras.test(m[3]))) return null;
    const fields = m[2].split(/[|｜]/).map(v => v.trim());
    if (fields.length !== (fields[0] === '战' ? 6 : 4)) return null;
    return {row:[...fields,m[1].trim()].join('|'),skipped:!!m[3]};
}

function validFact(fact) {
    if (!fact) throw new RecordIssue('缺少「目标或依据」。');
    if (fact.length > 140) throw new RecordIssue('「目标或依据」超过 140 字。');
    if (/[<>]|风险[：:]|(?:成功|失败)(?:则|的话会|后将)/u.test(fact)) throw new RecordIssue('「目标或依据」含标记或剧情后果，请只填目标和现场事实。');
}

export function inspectVerdict(turn, record, local = false) {
    const dice = floorDice(turn), summaries = [], notes = [], seen = new Set(), planned = [];
    let cursor = 0, where = '', extrasSkipped = false;
    try {
        if (typeof record !== 'string' || !record.trim()) throw new RecordIssue('裁定记录为空。');
        if (record.length > 1400 + (dice.length-1)*220) throw new RecordIssue('裁定记录过长。');
        const rows = record.trim().split(/[；;\n]+/).map(row => row.trim()).filter(Boolean);
        if (!rows.length || rows.length > dice.length*(local ? 2 : 1)+4) throw new RecordIssue('裁定行数为空或超出本楼上限。');
        for (const [i,raw] of rows.entries()) {
            where = '第 ' + (i+1) + ' 行';
            const receipt = receiptParts(raw);
            const row = receipt?.row ?? raw;
            if (skipExtras.test(raw) || receipt?.skipped) {
                if (seen.has('事') || seen.has('人')) throw new RecordIssue('说明写了跳过事件和 NPC，但前面已有相应裁定。');
                extrasSkipped = true;
                if (!receipt) continue;
            }
            const gate = local && /^\?([1-9]\d?)(成|败)[:：]\s*/u.exec(row);
            const fields = (gate ? row.slice(gate[0].length) : row).split(/[|｜]/).map(s=>s.trim());
            const kind = Object.hasOwn(aliases,fields[0]) ? aliases[fields[0]] : fields[0];
            if (!Object.hasOwn(kinds,kind)) throw new RecordIssue('分支无法识别，收到' + quoted(fields[0]) + '。应为行、战、事、人、略或缓。');
            const check = kind === '行' || kind === '战';
            where += '（' + kinds[kind] + (check ? '，第 '+(cursor+1)+' 颗骰' : '') + '）';
            if (gate) {
                const prior = Number(gate[1])-1;
                if (!check || prior >= planned.length) throw new RecordIssue('前置条件没有对应的先前行动或交锋。');
                if (planned[prior] !== gate[2]) { planned.push(null); continue; }
            }
            if (check) {
                if (cursor >= dice.length) throw new RecordIssue('骰序超出本楼 ' + dice.length + ' 颗上限。');
                const count = kind === '战' ? 7 : 5;
                fields[0] = kind;
                if (fields.length === count) {
                    fields[count-1] = fields[count-1].replace(/[。.!！]+$/u,'').trim();
                    if (fields[count-1]) validFact(fields[count-1]);
                }
                const summary = checkVerdict(fields,dice[cursor],local,cursor+1);
                cursor++;
                summaries.push(summary);
                if (local) planned.push(summary.endsWith('，成功。') ? '成' : '败');
                if (/通过$/.test(fields[count-2])) notes.push('第 '+(i+1)+' 行结果栏为'+quoted(fields[count-2])+'，已按「'+(summary.endsWith('，成功。')?'成功':'失败')+'」核对。');
                if (receipt || /\d/.test(fields[kind === '战' ? 2 : 1]+fields[kind === '战' ? 3 : 2]) || /d100/i.test(fields[count-2]))
                    notes.push('第 '+(i+1)+' 行已识别带数值的'+kinds[kind]+'写法，所报数值已核对。');
            } else {
                if (seen.has(kind)) throw new RecordIssue('该分支重复出现。');
                seen.add(kind);
                if (kind === '事' || kind === '人') {
                    if (extrasSkipped) throw new RecordIssue('同时记录了跳过和选中该分支。');
                    if (fields.length === 4) validFact(fields[3]);
                    fields[0] = kind;
                    summaries.push(poolVerdict(kind === '事' ? turn.events : turn.reactions,fields,local));
                } else {
                    if (fields.length !== 2) throw new RecordIssue('应填写分支和事实两栏，收到 '+fields.length+' 栏。');
                    if (kind === '略' && rows.some(s => s!==raw && !skipExtras.test(s))) throw new RecordIssue('整楼「略过」与其他裁定并存。');
                    const fact = fields[1].replace(/[。.!！]+$/u,'').trim();
                    validFact(fact);
                    summaries.push((kind === '略' ? '本轮无需判定' : '暂缓判定')+' · '+fact+'。');
                }
            }
        }
        where = '';
        if (!summaries.length) throw new RecordIssue('只说明跳过了附加分支，缺少本楼行动或无需判定记录。');
        if (extrasSkipped) notes.push('事件与 NPC 反应已略过，不占骰。');
        return {verdict:summaries,notes};
    } catch (e) {
        if (!(e instanceof RecordIssue)) throw e;
        return {verdict:null,notes,checked:summaries,problem:where + (where?'：':'') + e.message};
    }
}

export function confirmVerdict(turn,record,local=false) {
    return inspectVerdict(turn,record,local).verdict;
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

// Only use a single, explicit, fully numerical receipt from this reply. Ignore general prose.
function replyReceipt(body, reasoning) {
    const lines = new Set();
    let extraCheck = false;
    for (const text of [body, reasoning]) {
        if (typeof text !== 'string') continue;
        let seen = false;
        for (const line of text.split('\n')) {
            if (/^\s*(?:[-*]\s*)?(?:\*\*)?公平骰(?:检定|判定)(?:\*\*)?\s*[：:]/u.test(line)) {
                if (seen) return {problem:'本次回复列了多条检定说明，无法用单项说明确认整楼。'};
                if (line.length > 600) return {problem:'检定说明超过 600 字，无法识别为单项记录。'};
                seen = true;
                lines.add(line.trim());
                if (lines.size > 1) return {problem:'本次回复有不同的检定说明，无法唯一确认。'};
            } else if (/(?:^|[（(;；])\s*(?:行|战|行动|交锋)\s*[｜|]/u.test(line)) {
                // Another check outside this receipt makes it unsafe to lock the whole floor from one line.
                extraCheck = true;
            }
        }
    }
    if (lines.size !== 1) return null;
    if (extraCheck) return {problem:'检定说明以外还有其他检定项，单项说明不足以确认整楼。'};
    const receipt = receiptParts([...lines][0]);
    if (!receipt) return {problem:'检定说明缺少可识别的目标和分栏条件。'};
    if (!receipt.skipped) return {problem:'检定说明没有明确事件和 NPC 是否跳过，无法确认整楼。'};
    if (!/d100\s*=\s*\d+\s*(?:≤|<=|>)/i.test(receipt.row.normalize('NFKC'))) return {problem:'检定说明缺少明确的 d100 骰点与阈值比较式。'};
    return receipt;
}

export function inspectReply(turn, message, item, type) {
    if (!(item?.body ?? message.mes)?.trim()) return {verdict:null,problem:'回复没有正文，本楼未锁定。',notes:[]};
    const primary = item && inspectVerdict(turn,item.record);
    const marker = '<!--FD-' + turn.token;
    if (!item && message.mes.includes(marker)) return {verdict:null,problem:'本楼隐藏记录的分隔或结束标记不完整。',notes:[]};
    if (!item && /<!--FD-/i.test(message.mes)) return {verdict:null,problem:'回复只含其他楼层或其他骰组的隐藏标记。',notes:[]};
    if (type === 'continue' && !item) return {verdict:null,notes:[],problem:'续写未附本楼隐藏记录，无法把上段的检定说明认作本次裁定。'};
    const receipt = type !== 'continue' && replyReceipt(item?.body ?? message.mes,message.extra?.reasoning);
    if (receipt?.problem) {
        if (primary) {
            if (!primary.verdict) primary.notes.push('另附说明无法补全记录。'+receipt.problem);
            return primary;
        }
        return {verdict:null,notes:[],problem:'未附本楼隐藏记录。'+receipt.problem};
    }
    if (receipt) {
        const reviewed = inspectVerdict(turn,receipt.row + '；事/人略过');
        if (primary?.verdict) {
            if (!reviewed.verdict || auditText(reviewed.verdict) !== auditText(primary.verdict)) {
                primary.notes.push('隐藏记录已核对；另附检定说明与它不一致。' +
                    (reviewed.problem ?? ('说明列出：' + auditText(reviewed.verdict))) + ' 本楼按隐藏记录锁定。');
            }
            return primary;
        }
        if (!item) {
            reviewed.notes.unshift('回复未附本楼隐藏记录，改为核对本次回复明确标出的检定说明。');
            return reviewed;
        }
        if (reviewed.verdict) {
            // A numerical record may omit the goal. Recover only that field and compare both calculations.
            const goal = receipt.row.split('|').at(-1);
            const rows = item.record.trim().split(/[；;\n]+/).map(r=>r.trim()).filter(r=>r && !skipExtras.test(r));
            if (rows.length === 1 && /缺少「目标或依据」/.test(primary.problem)) {
                const repaired = inspectVerdict(turn,rows[0].replace(/[|｜]\s*$/,'')+'|'+goal);
                if (repaired.verdict?.[0] === reviewed.verdict[0]) {
                    reviewed.notes.unshift('隐藏记录缺少行动目标，已用本次检定说明补全并交叉核对。');
                    return reviewed;
                }
            }
            primary.notes.push('检定说明单独复核：' + auditText(reviewed.verdict) + ' 隐藏记录仍有问题。');
        }
    }
    return primary || {verdict:null,notes:[],problem:'本次回复未附可识别的本楼裁定，也没有可用于确认的新检定说明。'};
}

