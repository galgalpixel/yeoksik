'use strict';
/* AI 번역 (Google Gemini API, 내 API 키로 직접 호출). 누를 때만 부름. */
const AI = (() => {
  const BASE = 'https://generativelanguage.googleapis.com/v1beta/';

  async function call(path, key, body, signal) {
    let r;
    // 응답이 너무 오래 없으면(45초) 끊음
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort('timeout'), 45000);
    if (signal) { if (signal.aborted) ctl.abort('user'); else signal.addEventListener('abort', () => ctl.abort('user'), { once: true }); }
    try {
      r = await fetch(BASE + path, {
        signal: ctl.signal,
        method: body ? 'POST' : 'GET',
        headers: Object.assign({ 'x-goog-api-key': key }, body ? { 'Content-Type': 'application/json' } : {}),
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) {
      clearTimeout(t);
      if (ctl.signal.aborted) {
        if (ctl.signal.reason === 'user') { const x = new Error('번역을 중지했어요'); x.stopped = true; throw x; }
        const x = new Error('구글에서 45초 동안 답이 없었어요'); x.busy = true; throw x;
      }
      throw new Error('인터넷에 연결되어 있지 않거나 서버에 닿지 않아요');
    }
    clearTimeout(t);
    let j = null; try { j = await r.json(); } catch (e) {}
    if (!r.ok) {
      const msg = (j && j.error && j.error.message) || r.statusText;
      if (r.status === 400 && /api key/i.test(msg)) throw new Error('API 키가 올바르지 않아요. 설정에서 다시 넣어 주세요');
      if (r.status === 401) throw new Error('구글이 이 키를 받지 않았어요(' + msg + '). 설정에서 모델을 최신 버전(이름 숫자가 큰 것)으로 바꿔 보거나, AI Studio에서 새 프로젝트로 키를 다시 만들어 보세요');
      if (r.status === 403) throw new Error('이 키로는 쓸 수 없어요 (' + msg + ')');
      if (r.status === 429) { const e = new Error('무료 사용 한도에 걸렸어요. 잠시 뒤에 다시 누르거나 설정에서 다른 모델을 골라 보세요'); e.limit = true; throw e; }
      if (r.status === 404) throw new Error('고른 모델을 찾을 수 없어요. 설정에서 모델을 다시 골라 주세요');
      if (r.status === 503 || r.status === 500 || /high demand|overloaded|unavailable/i.test(msg)) { const e = new Error('지금 이 모델을 쓰는 사람이 많아서 구글이 잠시 받지 않고 있어요'); e.busy = true; throw e; }
      throw new Error(msg || ('오류 ' + r.status));
    }
    return j;
  }

  // 번역에 쓸 만한 모델 목록 (flash 계열을 위로)
  async function models(key) {
    const j = await call('models?pageSize=200', key);
    const skip = /(image|tts|audio|live|embed|vision|aqa|learnlm|robotics|computer|native|veo|imagen)/i;
    const list = (j.models || []).filter(m => (m.supportedGenerationMethods || []).includes('generateContent') && /gemini/i.test(m.name) && !skip.test(m.name))
      .map(m => ({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name }));
    const ver = id => { const x = id.match(/(\d+(?:\.\d+)?)/); return x ? parseFloat(x[1]) : 0; };
    const rank = id => (/flash/.test(id) ? 0 : 1) + (/lite/.test(id) ? 0.5 : 0) + (/(preview|exp)/.test(id) ? 2 : 0);
    list.sort((a, b) => rank(a.id) - rank(b.id) || ver(b.id) - ver(a.id) || a.id.localeCompare(b.id));
    return list;
  }

  async function translate({ key, model, prompt, signal }) {
    const body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 1024 },
      // 만화 대사의 거친 말·싸움 장면이 지나치게 막히지 않도록 기준을 '심한 것만 차단'으로
      safetySettings: ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT']
        .map(category => ({ category, threshold: 'BLOCK_ONLY_HIGH' })),
    };
    const j = await call('models/' + encodeURIComponent(model) + ':generateContent', key, body, signal);
    if (j.promptFeedback && j.promptFeedback.blockReason) throw new Error('AI가 이 대사는 번역하지 않았어요 (내용 제한). 직접 번역해 주세요');
    const c = (j.candidates || [])[0];
    const text = c && c.content && (c.content.parts || []).filter(p => p.text && !p.thought).map(p => p.text).join('').trim();
    if (!text) {
      if (c && /SAFETY|PROHIBITED|BLOCK/i.test(c.finishReason || '')) throw new Error('AI가 이 대사는 번역하지 않았어요 (내용 제한). 직접 번역해 주세요');
      throw new Error('AI가 빈 답을 보냈어요. 다시 눌러 보세요');
    }
    return text.replace(/^["“「『]|["”」』]$/g, '').trim();
  }
  return { models, translate };
})();
