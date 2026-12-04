/* Internal markers survive macro expansion and are removed before sending the request. */
const nonce = Math.random().toString(36).slice(2);
export const presetSlot = '[fd-preset-' + nonce + ']';
const start = '[fd-auto-' + nonce + ']';
const end = '[/fd-auto-' + nonce + ']';
export const budgetSlot = text => start + text + end;
export const requestTag = id => '[fd-request-' + nonce + '-' + id + ']';
const requestTags = new RegExp('\\[fd-request-' + nonce + '-\\d+\\]', 'g');

function stripBudget(value, replacement = '') {
    let from = value.indexOf(start);
    while (from >= 0) {
        const to = value.indexOf(end, from + start.length);
        if (to < 0) break;
        value = value.slice(0, from) + replacement + value.slice(to + end.length);
        from = value.indexOf(start, from + replacement.length);
    }
    return value;
}

function mapContent(messages, edit) {
    const chat = [];
    for (const message of messages) {
        let content = message.content;
        if (Array.isArray(content)) {
            let changed = false;
            const parts = [];
            for (const part of content) {
                if (part?.type !== 'text') { parts.push(part); continue; }
                const text = edit(part.text);
                changed ||= text !== part.text;
                if (text === part.text || text.trim()) parts.push(text === part.text ? part : {...part, text});
            }
            if (changed) content = parts;
        } else if (typeof content === 'string') {
            content = edit(content);
        }
        if (content !== message.content && !message.tool_calls &&
            (Array.isArray(content) ? !content.length : !content.trim())) continue;
        chat.push(content === message.content ? message : {...message, content});
    }
    return chat;
}

export function presentIn(messages, text) {
    return Array.isArray(messages) && messages.some(m => typeof m.content === 'string' ? m.content.includes(text) :
        Array.isArray(m.content) && m.content.some(p => p?.type === 'text' && p.text?.includes(text)));
}

// The first surviving preset position wins, even in a mixed image/text message.
export function placeInChat(messages, text = '') {
    let placed = false;
    const preset = presentIn(messages, presetSlot);
    const chat = mapContent(messages, value => {
        let clean = stripBudget(value).replace(requestTags, '');
        // A later hook may receive a copy of the already-placed story. Keep its position.
        if (preset && text) clean = clean.replaceAll(text, '');
        const target = preset ? presetSlot : text;
        if (!target) return clean;
        return clean.replaceAll(target, () => {
            if (placed) return '';
            placed = true;
            return text;
        });
    });
    if (!text || placed) return {chat, preset, existing:placed && !preset};
    let at = chat.length;
    while (at && chat[at - 1].role === 'assistant' && !chat[at - 1].tool_calls) at--;
    const last = chat[at - 1];
    if (last?.role === 'system' && typeof last.content === 'string') {
        chat[at - 1] = {...last, content:last.content.trimEnd() + '\n\n' + text};
    } else chat.splice(at, 0, {role:'system', content:text});
    return {chat, preset:false};
}

export function placeInText(value, text = '', tag = '') {
    const preset = value.includes(presetSlot);
    const hasBudget = value.includes(start) && value.includes(end);
    // Keep the host's existing text-completion position and its assistant prefix.
    const target = preset ? presetSlot : hasBudget ? start : tag;
    let clean = stripBudget(value, !preset && text ? start : '');
    if (text && (!target || !clean.includes(target))) {
        // History or all depth slots were omitted. Preserve any trailing assistant prefill.
        return {value:text + '\n\n' + clean.replace(requestTags, ''), preset:false};
    }
    if (!target) return {value:clean.replace(requestTags, ''), preset};
    let placed = false;
    clean = clean.replaceAll(target, () => {
        if (placed) return '';
        placed = true;
        return text;
    });
    return {value:clean.replace(requestTags, ''), preset};
}
