// Match a direction from the selected preset to text that actually survived assembly.
// Never evaluate a preset macro here: random/variable macros may have side effects.
const action = /行动判定|行動判定|交锋判定|交鋒判定|检定流程|檢定流程|action checks?/i;
const workflow = /思维链|思維鏈|思考(?:链|鏈|流程|框架)|写作流程|寫作流程|创作流程|創作流程|正文生成流程|写作前检查|寫作前檢查|\bcot\b|chain[ _-]of[ _-]thought|pre[ -]?writing|writing workflow/i;
const heading = /^(?:#{1,6}\s*|【|\[|<|\*\*|(?:步骤|步驟|step)\s*\d+|\d+[.、)]\s*)/i;
const openingTag = /^<(?:thinking|reasoning|cot|chain_of_thought|思考|思维链|思維鏈)>$/i;

function candidate(row) {
    if (typeof row?.content !== 'string') return null;
    const body = row.content.replace(/\r\n/g, '\n').trim();
    const name = String(row.name || '');
    const named = action.test(name) || workflow.test(name);
    let best;
    for (const match of body.matchAll(/[^\n]+/g)) {
        const line = match[0].trim();
        if (!line || line.includes('{{') || line.includes('}}') || line.startsWith('</')) continue;
        const isHeading = heading.test(line) || /[:：]$/.test(line) || line.length <= 8;
        const rank = isHeading && action.test(line) ? 4 :
            isHeading && (workflow.test(line) || openingTag.test(line)) ? 3 : 0;
        if (rank && (!best || rank > best.rank)) best = {line, rank, after:true};
    }
    if (!best && named) {
        // Use a complete literal line; macro-only and ambiguous templates use the fallback.
        const line = body.split('\n').map(s => s.trim()).find(s => s.length >= 4 && !/[{}<>]/.test(s));
        if (line) best = {line, rank:action.test(name) ? 2 : 1, after:false};
    }
    if (!best) return null;
    const dynamic = body.includes('{{') || body.includes('}}');
    return {...best, body:dynamic ? '' : body, role:row.role || 'system', name:(name || best.line).slice(0,48)};
}

export function workflowCandidates(ctx, type) {
    let rows;
    if (ctx.mainApi === 'openai') {
        const settings = ctx.chatCompletionSettings;
        const orders = settings?.prompt_order;
        if (!Array.isArray(orders) || !Array.isArray(settings.prompts)) return [];
        const active = orders.find(o => String(o?.character_id) === '100001') ??
            orders.find(o => String(o?.character_id) === String(ctx.characterId));
        if (!Array.isArray(active?.order)) return [];
        const byId = new Map(settings.prompts.filter(Boolean).map(p => [p.identifier,p]));
        rows = active.order.filter(p => p?.enabled).map(p => byId.get(p.identifier)).filter(p =>
            p && !p.marker && (!p.injection_trigger?.length || p.injection_trigger.includes(type)));
    } else {
        const power = ctx.powerUserSettings;
        rows = [{name:'系统提示',content:power?.sysprompt?.enabled ? power.sysprompt.content : ''},
            {name:'上下文模板',content:power?.context?.story_string}];
    }
    const history = Array.isArray(ctx.chat) ? ctx.chat : [];
    return rows.map(candidate).filter(c => c && !history.some(m => typeof m?.mes === 'string' && m.mes.includes(c.body || c.line)))
        .sort((a,b) => b.rank - a.rank);
}

// Find one unambiguous location. Static entries can be embedded in a merged system message.
export function locateWorkflow(parts, candidates) {
    for (const c of candidates) {
        let found;
        for (const part of parts) {
            if (part.role && part.role !== c.role && !(part.role === 'developer' && c.role === 'system')) continue;
            const needle = c.body || c.line;
            const first = part.text.indexOf(needle);
            if (first < 0) continue;
            if (found || part.text.indexOf(needle, first + needle.length) >= 0) { found = null; break; }
            const at = first + (c.body ? c.body.indexOf(c.line) : 0);
            if (!c.body && ((at && part.text[at - 1] !== '\n') ||
                (part.text[at+c.line.length] && !/[\r\n]/.test(part.text[at+c.line.length])))) continue;
            found = {...part, at:at + (c.after ? c.line.length : 0), after:c.after, name:c.name};
        }
        if (found) return found;
    }
    return null;
}
