import test from 'node:test';
import assert from 'node:assert/strict';
import { judgeFloor } from '../profile-judge.js';
import { customKey } from '../judge-api.js';

const official = 'https://api.deepseek.com';
const hosts = [
    [official, 'deepseek-flash', 'deepseek', 4096],
    [official + '/v1/chat/completions', 'deepseek-v4-pro', 'deepseek', 4096],
    [official + '.example.invalid', 'deepseek-flash', 'openai', 1024],
    ['https://api.openai.com/v1', 'gpt-4o-mini', 'openai', 1024],
];

function floor(token) {
    const dice = [37, 14, 82, 69, 3, 27, 11, 90, 55, 63];
    return { token, die:dice[0], dice, events:{items:[], order:[]}, reactions:{items:[], order:[]} };
}

test('a saved official profile rejects a truncated reply before extracting the verdict',async()=>{
    const cfg={judgeRoute:'profile',judgeProfileId:'DS'};
    const limits=[];
    const ctx={chat:[{is_user:true,mes:'问好。'}],ConnectionManagerRequestService:{
        getSupportedProfiles:()=>[{id:'DS',mode:'cc',api:'deepseek',model:'deepseek-v4-pro'}],
        async sendRequest(id,_,limit,options){
            limits.push(limit);
            assert.equal(options.extractData,false);
            return {choices:[{finish_reason:limits.length===1?'length':'stop',message:{content:'略|问好'}}]};
        }
    }};
    const turn=floor('saved');
    const judge=()=>judgeFloor(ctx,cfg,turn,new Set(),new AbortController().signal);
    await assert.rejects(judge(),/长度上限/);
    assert.match((await judge())[0],/问好/);
    assert.deepEqual(limits,[4096,8192]);
});

test('manual retry ceiling, short completions reset it and retry state never reaches the floor',async t=>{
    const {judge}=fixture(t,official,'deepseek-v4-pro');
    const turn=floor('capped'),before=structuredClone(turn),limits=[];
    globalThis.fetch=async(path,options)=>{
        limits.push(JSON.parse(options.body).max_tokens);
        return Response.json({choices:[{finish_reason:limits.length<4?'length':'stop',message:{content:'略|问好'}}]});
    };
    for(let i=0;i<3;i++)await assert.rejects(judge(turn),/长度上限/);
    await judge(turn);
    await judge(turn);
    assert.deepEqual(limits,[4096,8192,8192,8192,4096]);
    assert.deepEqual(turn,before);
});

function fixture(t, judgeAddress, judgeModel) {
    const ctx = {chat:[{is_user:true,mes:'我修好计分器。'}], extensionSettings:{}, getRequestHeaders:()=>({})};
    const cfg = {judgeRoute:'custom', judgeAddress, judgeModel};
    const calls = [];
    const saved = globalThis.fetch;
    globalThis.fetch = async (path, options) => {
        assert.equal(path, '/api/backends/chat-completions/generate');
        const body = JSON.parse(options.body);
        calls.push(body);
        // The partial reply is itself valid. Only the stop reason reveals truncation.
        const message = {content:'行|一般|中性|*|目标：修好计分器，依据：已有工具'};
        return Response.json({choices:[{finish_reason:calls.length===1?'length':'stop', message}]});
    };
    t.after(()=>{ globalThis.fetch = saved; });
    const judge = turn => judgeFloor(ctx,cfg,turn,new Set(),new AbortController().signal);
    return {ctx,cfg,calls,judge};
}

for (const [address,model,source,limit] of hosts) {
    test(model + ' at ' + address + ' retries only when asked, with the same dice', async t => {
        const {ctx,calls,judge} = fixture(t,address,model);
        customKey(ctx,official+'/v1','synthetic-fixture');
        const turn = floor('first');
        const original = [...turn.dice];
        await assert.rejects(judge(turn), /长度上限/);
        assert.equal(calls.length,1);
        assert.equal(turn.verdict,undefined);
        assert.deepEqual(turn.dice,original);
        const verdict = await judge(turn);
        assert.match(verdict[0], /37 ≤ 50，成功/);
        assert.equal(turn.die,original[0]);
        assert.deepEqual(turn.dice,original);
        assert.deepEqual(calls.map(b=>b.max_tokens),[limit,limit*2]);
        for (const body of calls) {
            assert.equal(body.chat_completion_source,source);
            assert.equal(body.model,model);
            assert.equal(body.reverse_proxy,new URL(address).origin + '/v1');
            assert.equal(body.proxy_password,source==='deepseek'?'synthetic-fixture':'');
            assert.equal(body.stream,false);
            assert.equal(body.max_completion_tokens,undefined);
            if (source==='deepseek') assert.equal(body.reasoning_effort,'none');
            else for (const field of ['reasoning_effort','include_reasoning','thinking']) {
                assert.equal(Object.hasOwn(body,field),false,field);
            }
        }
    });
}

test('a different model on a truncated floor keeps its ordinary budget', async t => {
    const {cfg,calls,judge} = fixture(t,official,'deepseek-flash');
    const turn = floor('same');
    await assert.rejects(judge(turn), /长度上限/);
    cfg.judgeModel = 'deepseek-v4-pro';
    await judge(turn);
    assert.deepEqual(calls.map(b=>b.max_tokens),[4096,4096]);
});

test('the next player message does not inherit a truncated floor’s budget', async t => {
    const {ctx,calls,judge} = fixture(t,'https://dice.invalid/v1','fast');
    await assert.rejects(judge(floor('first')), /长度上限/);
    ctx.chat.push({is_user:true,mes:'我继续修计分器。'});
    await judge(floor('second'));
    assert.deepEqual(calls.map(b=>b.max_tokens),[1024,1024]);
});

test('a profile returning a valid-looking but truncated verdict cannot lock the floor', async () => {
    const cfg = {judgeRoute:'profile',judgeProfileId:'fixture'};
    let calls = 0;
    const ctx = {chat:[{is_user:true,mes:'你好。'}], ConnectionManagerRequestService:{
        getSupportedProfiles:()=>[{id:'fixture',mode:'cc',api:'openai'}],
        async sendRequest() {
            calls++;
            return {content:'略|闲聊', finish_reason:'length'};
        },
    }};
    const turn = floor('profile');
    await assert.rejects(judgeFloor(ctx,cfg,turn,new Set(),new AbortController().signal), /长度上限/);
    assert.equal(calls,1);
    assert.equal(turn.verdict,undefined);
});
