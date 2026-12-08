import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EVALUATION_PROMPT, chatCompletionsUrl, mergeAiSettings, requestAiEvaluationBatch, unevaluatedRows, validateAiSettings } from '../lib/ai.js';

test('incremental AI evaluation selects only creators without a saved result', () => {
  const rows = [{ creator: { id: 'old' } }, { creator: { id: 'new' } }, { creator: { id: 'also-new' } }];
  const previous = { old: { fitScore: 82, summary: '保留这个结果' } };
  assert.deepEqual(unevaluatedRows(rows, previous).map(row => row.creator.id), ['new', 'also-new']);
  assert.equal(previous.old.summary, '保留这个结果');
  assert.deepEqual(unevaluatedRows(rows, { old: previous.old, new: { fitScore: 60 } }), [{ creator: { id: 'also-new' } }]);
});

test('Tencent OpenAI-compatible settings require HTTPS Tencent hosts and a valid model', () => {
  assert.equal(validateAiSettings({}).baseUrl, 'https://tokenhub.tencentmaas.com/v1');
  assert.equal(validateAiSettings({}).model, 'deepseek-v3');
  assert.equal(validateAiSettings({}).evaluationPrompt, DEFAULT_EVALUATION_PROMPT);
  assert.equal(chatCompletionsUrl('https://tokenhub.tencentmaas.com/v1'), 'https://tokenhub.tencentmaas.com/v1/chat/completions');
  const settings = validateAiSettings({ baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1/', model: 'hunyuan-turbos-latest', apiKey: 'secret' });
  assert.equal(settings.baseUrl, 'https://api.hunyuan.cloud.tencent.com/v1');
  assert.equal(validateAiSettings({ baseUrl: settings.baseUrl, model: 'x', apiKey: 'Bearer sk-example-key' }).apiKey, 'sk-example-key');
  assert.equal(chatCompletionsUrl(settings.baseUrl), 'https://api.hunyuan.cloud.tencent.com/v1/chat/completions');
  assert.equal(chatCompletionsUrl('https://api.hunyuan.cloud.tencent.com/v1/chat/completions'), 'https://api.hunyuan.cloud.tencent.com/v1/chat/completions');
  assert.throws(() => validateAiSettings({ baseUrl: 'http://api.hunyuan.cloud.tencent.com/v1', model: 'x' }), /HTTPS/);
  assert.throws(() => validateAiSettings({ baseUrl: 'https://example.com/v1', model: 'x' }), /腾讯云域名/);
  assert.throws(() => validateAiSettings({ baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: '' }), /模型名称/);
});

test('changing Tencent endpoint never forwards a previously saved API key to another host', () => {
  const previous = { baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'model-a', apiKey: 'key-a' };
  assert.equal(mergeAiSettings(previous, { baseUrl: previous.baseUrl, model: 'model-b', apiKey: '' }).apiKey, 'key-a');
  assert.throws(() => mergeAiSettings(previous, { baseUrl: 'https://api.lkeap.cloud.tencent.com/v1', model: 'model-b', apiKey: '' }), /不会沿用旧密钥/);
  assert.equal(mergeAiSettings(previous, { baseUrl: 'https://api.lkeap.cloud.tencent.com/v1', model: 'model-b', apiKey: 'key-b' }).apiKey, 'key-b');
});

test('custom evaluation prompts are validated, persisted, and used verbatim', async () => {
  const previous = { baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'model-a', apiKey: 'key-a', evaluationPrompt: DEFAULT_EVALUATION_PROMPT };
  const customPrompt = '请重点看达人近期的身体护理带货样本；每个结论都简洁说明数据依据。';
  const settings = mergeAiSettings(previous, { ...previous, apiKey: '', evaluationPrompt: customPrompt });
  assert.equal(settings.evaluationPrompt, customPrompt);
  assert.throws(() => validateAiSettings({ evaluationPrompt: 'x'.repeat(12001) }), /12,000/);

  let request;
  await requestAiEvaluationBatch({
    settings, creators: [{ ref: 'R1', metrics: {} }],
    fetchImpl: async (url, options) => {
      request = JSON.parse(options.body);
      return { ok: true, async json() { return { choices: [{ message: { content: '{"evaluations":[{"ref":"R1","fitScore":60,"priority":"先小样测试","summary":"样本相关，流量待核实。","strengths":[],"risks":[],"followUp":[]}]}' } }] }; } };
    }
  });
  assert.ok(request.messages[0].content.startsWith(customPrompt));
  assert.match(request.messages[0].content, /仅返回一个 JSON 对象/);
});

test('batch evaluation sends anonymous product and performance metrics without prior scores', async () => {
  let request;
  const result = await requestAiEvaluationBatch({
    settings: { baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-test', apiKey: 'local-secret' },
    creators: [{ ref: 'R1', metrics: { category: '个护家清', followers: '8万', productNames: ['保湿面霜', '沐浴露'], productSampleSize: 2, avgPrice: '99', liveSettlement: '10万-100万', scene: { avgOnline: '300', conversionRate: '3%' } } }],
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, async json() { return { choices: [{ message: { content: '```json\n{"evaluations":[{"ref":"R1","fitScore":82,"priority":"先小样测试","summary":"指标较匹配。","strengths":["结算符合目标"],"risks":[],"followUp":["确认样品表现"]}]}\n```' } }] }; } };
    }
  });
  assert.equal(request.url, 'https://api.hunyuan.cloud.tencent.com/v1/chat/completions');
  assert.equal(request.options.headers.Authorization, 'Bearer local-secret');
  const body = JSON.parse(request.options.body);
  assert.equal(body.model, 'hunyuan-test');
  assert.doesNotMatch(body.messages[1].content, /local-secret|wechat|profileUrl|creatorUid/i);
  assert.doesNotMatch(body.messages[1].content, /currentScore|currentGrade|currentReasons|missingMetrics|scoringWeights|coverage/i);
  assert.match(body.messages[0].content, /英国研发/);
  assert.match(body.messages[0].content, /佣金不纳入评分/);
  assert.match(body.messages[0].content, /10万–100万元/);
  assert.match(body.messages[0].content, /只根据本次提供.*独立评估/);
  assert.match(body.messages[1].content, /productNames/);
  assert.doesNotMatch(body.messages[1].content, /"criteria"/);
  assert.equal(result.get('R1').fitScore, 82);
  assert.deepEqual(result.get('R1').strengths, ['结算符合目标']);
});

test('batch evaluation rejects malformed or mismatched model results without returning partial data', async () => {
  const settings = { baseUrl: 'https://api.hunyuan.cloud.tencent.com/v1', model: 'hunyuan-test', apiKey: 'secret' };
  const creators = [{ ref: 'R1', metrics: {} }, { ref: 'R2', metrics: {} }];
  const fetchImpl = async () => ({ ok: true, async json() { return { choices: [{ message: { content: '{"evaluations":[{"ref":"R1","fitScore":60,"priority":"优先联系"}]}' } }] }; } });
  await assert.rejects(requestAiEvaluationBatch({ settings, creators, fetchImpl }), /未返回本批全部达人/);
  await assert.rejects(requestAiEvaluationBatch({ settings, creators: [{ ref: 'R1', metrics: {} }], fetchImpl: async () => ({ ok: false, status: 429, async json() { return {}; } }) }), /HTTP 429/);
  await assert.rejects(requestAiEvaluationBatch({
    settings, creators: [{ ref: 'R1', metrics: {} }],
    fetchImpl: async () => ({ ok: false, status: 401, async json() { return { error: { code: 'invalid_api_key', message: 'Invalid key sk-supersecret123456' } }; } })
  }), error => /401.*invalid_api_key/.test(error.message) && error.message.includes('sk-***') && !error.message.includes('supersecret'));
  await assert.rejects(requestAiEvaluationBatch({
    settings, creators: [{ ref: 'R1', metrics: {} }],
    fetchImpl: async () => ({ ok: false, status: 401, async json() { return { error: { code: '401002', message: 'The API Key does not exist or signature verification failed.' } }; } })
  }), error => /401002/.test(error.message) && /完整 API Key/.test(error.message) && /Key ID/.test(error.message));
});
