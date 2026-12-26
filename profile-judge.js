import { inspectVerdict, judgePrompt } from './story-turn.js';
import { customJudge, mainJudge, judgeText, JudgeConfigError, JUDGE_TOKEN_LIMIT, judgeBudget, officialDeepSeek, checkCompletion, briefDeepSeek } from './judge-api.js';
import {sceneText,judgeMessages,structuredJudge,judgeRecord} from './judge-format.js';
import { floorDice } from './scene-check.js';

export function supportedProfiles(ctx) {
    try { return (ctx.ConnectionManagerRequestService?.getSupportedProfiles() ?? []).filter(p => p.mode === 'cc'); }
    catch { return []; }
}

async function profileRequest(ctx, profileId, messages, signal, maxTokens, turn, format) {
    const profile = supportedProfiles(ctx).find(p => p.id === profileId);
    if (!profile) throw Error('所选酒馆连接不可用');
    // Older hosts use the active Custom credential, even for a different profile URL.
    const endpoint = value => String(value || '').trim().replace(/\/+$/, '');
    const provider = ctx.CONNECT_API_MAP?.[profile.api]?.source || profile.api;
    if (provider === 'custom' && (!endpoint(profile['api-url']) || endpoint(profile['api-url']) !== endpoint(ctx.chatCompletionSettings?.custom_url))) {
        throw Error('此自定义地址与酒馆当前自定义地址不同；请使用自带凭据的 OpenAI 反向代理连接');
    }
    const address = profile['api-url'] || profile.reverse_proxy;
    const official = address ? officialDeepSeek(address) : provider === 'deepseek';
    const budget = judgeBudget(turn,['profile',profileId,provider,address,profile.model],maxTokens,official);
    // Preserve the finish reason when using DeepSeek. Other connections
    // retain their provider-specific message extraction.
    const schema = official && !profile.proxy && provider==='deepseek' && briefDeepSeek(profile.model)
        ? structuredJudge(messages,turn,format) : null;
    const result = await ctx.ConnectionManagerRequestService.sendRequest(profileId, schema?.messages ?? messages, budget.limit,
        {signal, stream:false, includePreset:false, extractData:!official},
        ...(schema?[{json_schema:schema.json_schema}]:[]));
    checkCompletion(result,budget);
    const first = result?.choices?.[0];
    return first ? judgeText(first.message?.content ?? first.text) : result;
}

function excerpt(value, limit) {
    const text = sceneText(value);
    if (text.length <= limit) return text;
    const head = Math.floor(limit / 3);
    return text.slice(0,head) + '…' + text.slice(-(limit-head-1));
}

export async function judgeFloor(ctx, cfg, turn, omittedNotes, signal, log) {
    const c = ctx.getCharacterCardFields?.() ?? {};
    const data = ctx.characters?.[ctx.characterId]?.data ?? {};
    const fields = [['玩家',c.persona],['角色',c.description || data.description],['性格',c.personality || data.personality],['场景',c.scenario || data.scenario]];
    const card = fields.map(([name, value]) => [name, excerpt(value, 420)]).filter(([,value]) => value).map(pair => pair.join('：'));
    const lastUser = ctx.chat.findLastIndex(m => m.is_user);
    const recent = (lastUser < 0 ? ctx.chat : ctx.chat.slice(0,lastUser + 1)).filter(m => !m.is_system && typeof m.mes === 'string').slice(-5);
    const history = recent.map((m,i) => {
        const limit = i === recent.length - 1 ? 1400 : i === recent.length - 2 ? 640 : 240;
        return excerpt(m.name || (m.is_user ? '玩家' : '角色'),40) + '：' + excerpt(m.mes,limit);
    });
    const messages = judgeMessages(judgePrompt(turn, omittedNotes), [...card, ...history].join('\n'));
    const maxTokens = Math.max(JUDGE_TOKEN_LIMIT, 256 + 64 * floorDice(turn).length);
    let result;
    if (cfg.judgeRoute === 'main') result = await mainJudge(ctx,messages,signal,maxTokens,turn);
    else if (cfg.judgeRoute === 'custom') result = await customJudge(ctx,cfg,messages,signal,maxTokens,turn);
    else if (cfg.judgeRoute === 'profile') result = await profileRequest(ctx,cfg.judgeProfileId,messages,signal,maxTokens,turn);
    else throw Error('所选酒馆连接不可用');
    const record = judgeRecord(judgeText(typeof result === 'string' ? result : result?.content),turn);
    const review = inspectVerdict(turn,record,true);
    for (const note of review.notes) log?.(note);
    if (!review.verdict) {
        for (const line of review.checked ?? []) log?.('此项已核对，整楼尚未锁定：' + line);
        throw new JudgeConfigError('本楼未锁定。' + review.problem);
    }
    return review.verdict;
}
