import assert from 'node:assert/strict';
import test from 'node:test';
import { actionOdds, DIFFICULTY } from '../engine.js';
import { auditText, checkInstructions } from '../scene-check.js';
import { confirmVerdict, inspectVerdict, inspectReply, readRecord, storyPool, storyPrompt, judgePrompt } from '../story-turn.js';

test('action rule names, numerical base chances and boundary comparisons match the engine', () => {
    const turn={die:88};
    assert.match(checkInstructions(88),/基值90\/70\/50\/30\/10\/0/);
    for (const [difficulty,entry] of Object.entries(DIFFICULTY)) {
        for (const [state,modifier] of [['不利',-15],['中性',0],['有利',15]]) {
            const n=actionOdds({difficulty,modifier}).probability;
            const result=n>=88?'成':'败';
            const verdict=confirmVerdict(turn,['行',entry.name,state,n+'%'+result,'修理古钟'].join('|'));
            assert.ok(auditText(verdict).includes('成功阈值 '+n+'%，88 '+(n>=88?'≤':'>')+' '+n));
        }
    }
    assert.match(auditText(confirmVerdict({die:50},'行|一般|中性|50%成功|修理古钟')),/50 ≤ 50，成功/);
    assert.match(auditText(['行动 · 旧楼。d100=88 / 阈值 1%，失败。']),/88 > 1，失败/);
    assert.match(inspectVerdict(turn,'行|极难|不利|5%败|工具不合适').problem,/复核.*88 > 1，失败/);
    assert.match(inspectVerdict(turn,'行|极低|不明|失败|工具不合适').problem,/行动难度无法识别.*极低/);
});

test('one-line model decisions are checked against the real threshold and weighted tickets', () => {
    const rows = [{name:'延续', enabled:true, weight:20}, {name:'变化', enabled:true, weight:10}];
    const turn = {die:58, events:storyPool(rows, 'E', () => 0.3), reactions:storyPool(rows, 'N', () => 0.3)};
    const combat = '战|一般|优势|中性|1|成|角色卡写明对方初学，双方均未受伤';
    assert.match(confirmVerdict(turn, combat)[0], /对手 1 人.*d100=58，成功阈值 65%，58 ≤ 65，成功/);
    assert.equal(confirmVerdict(turn, combat.replace('|成|', '|败|')), null);
    assert.equal(confirmVerdict(turn, combat.replace('|1|', '|2|')), null);
    assert.equal(confirmVerdict(turn, combat.replace('|成|', '|成|私自新增后果|')), null);
    assert.equal(confirmVerdict(turn, combat.replace('角色卡写明对方初学，双方均未受伤', '失败则对方会离开')), null);
    assert.match(confirmVerdict(turn, '行|困难|不利|败|工具不足')[0], /阈值 15%，58 > 15，失败/);
    assert.match(confirmVerdict(turn, '略|只是寒暄')[0], /无需判定/);
    assert.match(confirmVerdict(turn, '缓|看不清来者')[0], /暂缓判定/);
    const both = confirmVerdict(turn, '事|!E1 +E2|E2|已到交班时间；人|0|N1|有旧约');
    assert.equal(both.length,2);
    assert.match(both[0], /延续排除、变化×2/);
    assert.equal(confirmVerdict(turn, '事|!E1 +E2|E1|已到交班时间'),null);
    assert.equal(confirmVerdict(turn, '事|+N1|E1|错误分组'),null);
    assert.match(confirmVerdict(turn, '事|!E1 !E2|0|均与现场矛盾')[0], /全部排除/);
});

test('only the completed current-floor marker is removed, including on continuation', () => {
    const prefix='<!-- unrelated -->先前正文。\n', tail='新的正文。<!-- other -->';
    const text=prefix+'<!--FD-abc 略|只是寒暄 -->\n'+tail;
    assert.deepEqual(readRecord(text, 'abc'), {record:'略|只是寒暄', body:prefix+tail});
    assert.equal(readRecord(text, 'another'),null);
    assert.equal(readRecord('<!--FD-abc 未完成\n正文<!-- other -->','abc'),null);
});

test('multiple checks consume only the ordered prefix in both modes; weighted choices and idle turns cost zero', () => {
    const turn={die:18,dice:[18,86,97,74,5,33,42,98,60,71],
        token:'f',events:storyPool([{name:'钟响',weight:1,enabled:true}], 'E',()=>0.4),reactions:{items:[],order:[]}};
    const main='行|一般|中性|50%成|察觉脚步／走廊很静；事|0|E1|到了正点；战|一般|相当|中性|1|50%败|先碰到铃／双方同时伸手';
    const judge=main.replace('50%成','*').replace('50%败','*').replace('|E1|','|*|');
    const verdict=confirmVerdict(turn,main);
    assert.deepEqual(confirmVerdict(turn,judge,true),verdict);
    assert.match(auditText(verdict),/18 ≤ 50，成功[\s\S]*86 > 50，失败/);
    const brief=storyPrompt({...turn,verdict});
    assert.match(brief,/察觉脚步 18\/50 成功.*先碰到铃 86\/50 失败/);
    assert.doesNotMatch(brief,/97|走廊很静|双方同时伸手/);
    assert.doesNotMatch(judgePrompt(turn),/18,86|d100=/);
    assert.match(judgePrompt(turn),/最多10骰/);
    assert.equal(auditText(confirmVerdict(turn,'略|只是在问好')),'');
    assert.equal(auditText(confirmVerdict(turn,'事|0|E1|到了正点')),'');
    assert.equal(confirmVerdict(turn,main.replace('50%败','50%成')),null);
    assert.match(inspectVerdict(turn,main.replace('50%败','50%成')).problem,/第 2 颗骰.*86 > 50/);
    assert.equal(confirmVerdict({...turn,dice:[18]},main),null);
    const full={...turn,dice:Array.from({length:15},(_,i)=>i+1),die:1};
    const rows=full.dice.map((_,i)=>'行|一般|中性|50%成|动作'+(i+1)+'/现场依据');
    assert.equal(confirmVerdict(full,rows.join('\n')).length,15);
    assert.equal(confirmVerdict(full,[...rows,rows[0]].join('\n')),null);
    const max={...full,dice:Array(20).fill(50)};
    assert.equal(confirmVerdict(max,Array(20).fill(rows[0]).join('\n')).length,20);
});

test('unmet judge prerequisites skip the row and its die; subsequent checks still take the next unused die', () => {
    const turn={die:81,dice:[81,10,95]};
    const plan='行|一般|中性|*|辨清方向／光线暗；?1成:行|一般|中性|*|抄近路／路牌可见；?2成:行|一般|中性|*|提前抵达／路短；?1败:行|一般|中性|*|沿声音找路／听见铃声';
    const verdict=confirmVerdict(turn,plan,true);
    assert.equal(verdict.length,2);
    assert.match(verdict[0],/81 > 50，失败/);
    assert.match(verdict[1],/沿声音找路.*10 ≤ 50，成功/);
    assert.equal(confirmVerdict(turn,plan.replace('?1成','?2成'),true),null);
});

test('action and combat bind the stated goal and both outcomes to the floor, leaving narration to the preset', () => {
    const pool = {items:[], order:[]};
    const target = '目标：把信交到对方手中，依据：对方就在面前';
    for (const die of [50, 51]) {
        const turn = {die, events:pool, reactions:pool, token:'floor'};
        for (const branch of ['行|一般|中性', '战|一般|相当|中性|1']) {
            const record = branch + '|' + (die === 50 ? '50%成' : '50%败') + '|' + target;
            const verdict = confirmVerdict(turn, record);
            assert.ok(verdict[0].includes(target));
            assert.match(verdict[0], die === 50 ? /50 ≤ 50，成功/ : /51 > 50，失败/);
            for (const prompt of [storyPrompt(turn), storyPrompt({...turn, verdict})]) {
                for (const rule of ['成功须达成', '失败不得变相达成', '同楼不得抵消', '续写沿用', '挽回等下条玩家消息', '篇幅、文风、格式与其余剧情依主预设']) {
                    assert.ok(prompt.includes(rule), rule);
                }
            }
            assert.ok(storyPrompt({...turn, verdict}).includes('把信交到对方手中'));
        }
    }
    assert.match(storyPrompt({verdict:['行动 · 旧楼。d100=88 / 阈值 1%，失败。']}), /挽回等下条玩家消息/);
    for (const summary of ['本轮无需判定 · 正在寒暄。', '暂缓判定 · 来者身份不明。', '事件 · 正值交班。']) {
        assert.doesNotMatch(storyPrompt({verdict:[summary]}), /成功须达成|同楼不得抵消/);
    }
});

test('disabled and zero-weight entries are excluded while custom entries retain all three coefficients', () => {
    const pool=storyPool([
        {enabled:true,weight:10,name:'协商',id:'a'}, {enabled:true,weight:10,name:'观望',id:'b'},
        {enabled:true,weight:0,name:'忽略'}, {enabled:false,weight:200,name:'关闭'},
    ],'N',()=>0.5);
    assert.equal(pool.items.length,2);
    assert.deepEqual([...pool.order].sort(),['+N1','+N2','-N1','-N2','N1','N2']);
});

test('the same draws allow a different choice when the scene changes the coefficients', () => {
    const draws = [0.35, 0.45];
    const pool = storyPool([
        {name:'协商', enabled:true, weight:10}, {name:'观望', enabled:true, weight:10},
    ], 'N', () => draws.shift());
    function firstEligible(eligible) { return pool.order.find(code => eligible.includes(code)); }
    assert.equal(firstEligible(['N1', 'N2']), 'N1');
    assert.equal(firstEligible(['-N1', '+N2']), '+N2');
    assert.equal(firstEligible(['N2']), 'N2');
    assert.equal(firstEligible([]), undefined);
});

test('the prompt offers each narrative branch only with its own active candidates', () => {
    const rows = [{name:'候选', enabled:true, weight:10}];
    for (const events of [false, true]) {
        for (const reactions of [false, true]) {
            const prompt = storyPrompt({
                die:45, events:storyPool(events ? rows : [], 'E', () => 0.4),
                reactions:storyPool(reactions ? rows : [], 'N', () => 0.4),
            });
            assert.equal(prompt.includes('事：自然转场'), events);
            assert.equal(prompt.includes('E1=候选'), events);
            assert.equal(prompt.includes('人：未决NPC'), reactions);
            assert.equal(prompt.includes('N1=候选'), reactions);
            assert.equal(prompt.includes('全排除填0'), events || reactions);
            assert.match(prompt, /行：/);
            assert.match(prompt, /战：/);
        }
    }
});

test('annotated values, equivalent outcomes, and skipped optional branches preserve a confirmed success or failure', () => {
    const turn={dice:[19,55],token:'abc'};
    const rows='行｜一般５０｜中性（０）｜阈值50，取第一骰d100=19≤50，成功｜赶到站台；行|一般50|中性0|阈值50，取第2骰d100=55>50，检定未通过|取回车票；事/人按剧情自然推进略过。';
    const review=inspectVerdict(turn,rows);
    assert.match(review.verdict[0],/19 ≤ 50，成功/);
    assert.match(review.verdict[1],/55 > 50，失败/);
    assert.match(review.notes.join(' '),/未通过.*按「失败」核对/);
    assert.match(review.notes.join(' '),/不占骰/);
    for (const [fragment,replacement,field] of [
        ['取第一骰','取第二骰','骰序'],['d100=19','d100=18','骰点'],['阈值50','阈值45','阈值'],
        ['≤50','≤51','阈值'],['≤50','>50','比较符号'],['，成功｜','，失败｜','成败'],
        ['一般５０','一般45','一般'],['中性（０）','中性15','中性'],['一般50','未知','行动难度'],
    ]) {
        const failed=inspectVerdict(turn,rows.replace(fragment,replacement));
        assert.equal(failed.verdict,null);
        assert.ok(failed.problem.includes(field),failed.problem);
    }
    const partial=inspectVerdict(turn,rows.replace('d100=55','d100=56'));
    assert.equal(partial.checked.length,1);assert.match(partial.problem,/第 2 行.*骰点不符.*55 > 50，失败/);
    assert.match(inspectVerdict(turn,'战|一般|优势65|中性0|1人|*|抢球',true).verdict[0],/19 ≤ 65，成功/);
});

test('only an explicit matching current-reply receipt recovers an omitted record or missing goal', () => {
    const turn={dice:[19,55],token:'abc'};
    const math='行|一般50|中性0|阈值50，取第一骰d100=19≤50，成功';
    const line='- 公平骰检定：赶到站台（'+math+'）。事/人按剧情自然推进略过。';
    const msg={mes:'故事。',extra:{reasoning:line}};
    assert.match(inspectVerdict(turn,math).problem,/19 ≤ 50，成功.*缺少「目标或依据」/);
    assert.match(inspectReply(turn,msg,null,'normal').verdict[0],/赶到站台.*19 ≤ 50，成功/);
    assert.match(inspectReply(turn,msg,{body:'故事。',record:math},'normal').notes[0],/补全/);
    assert.equal(inspectReply(turn,msg,null,'continue').verdict,null);
    assert.equal(inspectReply(turn,{...msg,mes:'故事。<!--FD-abc 未完成'},null,'normal').verdict,null);
    for (const s of [line.replace('=19','=20'),line.replace('事/人按剧情自然推进略过。',''),line+'\n'+line.replace('赶到站台','买票'),line+'\n战|一般|相当|中性|1|成|抢球']) {
        assert.equal(inspectReply(turn,{...msg,extra:{reasoning:s}},null,'normal').verdict,null);
    }
    const bad=inspectReply(turn,msg,{body:'故事。',record:math.replace('=19','=20')+'|赶到站台'},'normal');
    assert.equal(bad.verdict,null);assert.match(bad.problem,/骰点不符/);assert.match(bad.notes.join(' '),/说明单独复核/);
    const primary=inspectReply(turn,{...msg,extra:{reasoning:line.replace('=19','=20')}},{body:'故事。',record:math+'|赶到站台'},'normal');
    assert.ok(primary.verdict);assert.match(primary.notes.join(' '),/另附检定说明与它不一致.*骰点不符/);
});
