import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeFloor } from '../profile-judge.js';
import { JudgeConfigError } from '../judge-api.js';

const official = 'https://api.deepseek.com/v1/chat/completions';
const line = '行|一般|中性|*|目标：修好计分器，依据：已有工具';
const story = '计分器又亮了，观众鼓起掌来。';
const rows = (...values) => JSON.stringify({rows:values});
const game = content => '<game>\n' + content + '\n</game>';
const fence = content => ['```text',content,'```'].join('\n');

function fixture(t, address = official, model = 'deepseek-flash') {
    const context = text => '<think>私下分析</think>' + game(text) +
        '<status_panel>面板内容</status_panel><!--FD-1234567890abcdef 略|旧判定 -->';
    const ctx = {
        extensionSettings:{}, getRequestHeaders:()=>({}),
        getCharacterCardFields:()=>({description:context('球场维修员')}),
        chat:[{mes:context('桌上有一套工具。')},{is_user:true,mes:'我试着修好计分器。'}],
    };
    const cfg = {judgeRoute:'custom', judgeAddress:address, judgeModel:model};
    const dice = [37,14,82,69,3,27,11,90,55,63];
    const turn = {token:'fedcba0987654321',die:dice[0],dice,events:{items:[],order:[]},reactions:{items:[],order:[]}};
    const calls = [];
    const saved = globalThis.fetch;
    let reply;
    globalThis.fetch = async (path, options) => {
        assert.equal(path,'/api/backends/chat-completions/generate');
        calls.push(JSON.parse(options.body));
        return Response.json({choices:[{finish_reason:'stop',message:{content:reply}}]});
    };
    t.after(()=>{ globalThis.fetch = saved; });
    const judge = content => {
        reply = content;
        return judgeFloor(ctx,cfg,turn,new Set(),new AbortController().signal);
    };
    return {calls,judge,turn};
}

test('official DeepSeek asks for JSON rows while keeping only visible scene material', async t => {
    const {calls,judge} = fixture(t);
    const verdict = await judge(rows(line));
    assert.equal(calls.length,1);
    const body = calls[0];
    assert.equal(body.json_schema?.value?.properties?.rows?.type,'array');
    const instruction = body.messages.find(m=>m.role==='system').content;
    assert.match(instruction,/JSON/i);
    assert.match(instruction,/rows/);
    const scene = body.messages.find(m=>m.role==='user').content;
    assert.doesNotMatch(scene,/<\/?(?:game|think|status_panel)\b|<!--FD-|私下分析|面板内容|旧判定/i);
    for (const fact of ['球场维修员','桌上有一套工具','我试着修好计分器']) assert.ok(scene.includes(fact),fact);
    assert.equal(verdict.length,1);
    assert.match(verdict[0],/修好计分器.*37 ≤ 50，成功/);
});

test('one complete game wrapper or code fence around a verdict is harmless', async t => {
    const {calls,judge} = fixture(t);
    for (const reply of [game(line),fence(line)]) {
        const verdict = await judge(reply);
        assert.equal(verdict.length,1);
        assert.match(verdict[0],/37 ≤ 50，成功/);
    }
    assert.equal(calls.length,2);
});

test('story prose and mixed responses never count as a verdict or a skip and do not retry', async t => {
    const {calls,judge,turn} = fixture(t);
    const before = [...turn.dice];
    for (const reply of [
        game(story), game(story+'\n'+line), game(line+'\n'+story), story+'\n'+game(line),
        line+'\n'+story, fence(line)+'\n'+story, rows(line,story), rows(story,line),
    ]) {
        const previous = calls.length;
        await assert.rejects(judge(reply),JudgeConfigError,reply);
        assert.equal(calls.length,previous+1);
        assert.equal(turn.verdict,undefined);
        assert.deepEqual(turn.dice,before);
    }
});

test('a ten-die floor rejects a 25th row even when the extra conditions spend no dice', async t => {
    const {calls,judge} = fixture(t);
    // Roll 37 succeeds, so each conditional failure branch would be skipped.
    const excessive = [line,...Array(24).fill('?1败:'+line)];
    await assert.rejects(judge(rows(...excessive)),/25 行.*24 行/);
    await assert.rejects(judge(excessive.join('\n')),/25 行.*24 行/);
    assert.equal(calls.length,2);
});

test('a valid retry after a bad wrapper preserves the original roll without accepting incomplete JSON', async t=>{
    const {calls,judge,turn}=fixture(t);
    await assert.rejects(judge(game(story)),/游戏正文/);
    for(const record of [rows(),rows(''),rows(line+'\n'+line),rows(null),rows(line).slice(0,-1),
        JSON.stringify({rows:[line],game:story}),game(line)+game(line),'<game>'+line]){
        await assert.rejects(judge(record),JudgeConfigError);
    }
    assert.equal(calls.length,9);
    assert.equal(turn.die,37);
    const verdict=await judge(game(fence(rows(line))));
    assert.match(verdict[0],/37 ≤ 50，成功/);
    assert.equal(calls.length,10);
    assert.ok(calls.every(c=>c.max_tokens===4096));
});

for (const [address,model] of [
    ['https://api.deepseek.com.example.invalid/v1','deepseek-flash'],
    ['https://api.openai.com/v1','gpt-4o-mini'],
]) {
    test('text-only judging stays available on '+address, async t => {
        const {calls,judge} = fixture(t,address,model);
        assert.match((await judge(line))[0],/37 ≤ 50，成功/);
        assert.equal(calls.length,1);
        assert.equal(Object.hasOwn(calls[0],'json_schema'),false);
        assert.doesNotMatch(calls[0].messages.find(m=>m.role==='system').content,/\bJSON\b|["']rows["']/i);
    });
}
