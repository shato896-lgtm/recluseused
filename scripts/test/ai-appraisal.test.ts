import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGenerateParams,
  callWithTimeout,
  configForModel,
  isSchemaUnsupportedError,
  normalizeApiKey,
  orderModelsWithCache,
  resolveModels,
  shouldFallbackModelError,
  stripResponseJsonSchema,
} from '../../server/aiProxy.mjs';
import { appraise } from '../../src/lib/appraise';
import { ruleAnalyze } from '../../src/services/analysis/ruleProvider';

test('resolveModels replaces invalid or deprecated models with active Gemini 4 models', () => {
  assert.deepEqual(resolveModels(undefined), ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']);
  assert.deepEqual(resolveModels('gemini-3.6-flash'), ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']);
  assert.deepEqual(resolveModels('gemini-2.0-flash'), ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']);
  assert.deepEqual(resolveModels('gemini-4-hydrogen'), ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash']);
  assert.equal(normalizeApiKey('  "AIzaTestKey123"  '), 'AIzaTestKey123');
});

test('configForModel applies low-latency thinking settings per model family and caches working model', () => {
  const base = { responseMimeType: 'application/json' };
  const g4 = configForModel(base, 'gemini-4-hydrogen');
  assert.deepEqual(g4.thinkingConfig, { thinkingLevel: 'LOW' });
  assert.equal('thinkingBudget' in g4.thinkingConfig, false);

  const g25 = configForModel(base, 'gemini-2.5-flash');
  assert.deepEqual(g25.thinkingConfig, { thinkingBudget: 0 });
  assert.equal('thinkingLevel' in g25.thinkingConfig, false);

  const g31 = configForModel(base, 'gemini-3.1-flash-lite');
  assert.equal('thinkingConfig' in g31, false);

  assert.deepEqual(orderModelsWithCache(['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'], 'gemini-2.5-flash'), [
    'gemini-2.5-flash',
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
  ]);
  assert.deepEqual(orderModelsWithCache(['gemini-4-hydrogen', 'gemini-2.5-flash'], 'unknown-model'), [
    'gemini-4-hydrogen',
    'gemini-2.5-flash',
  ]);
});

test('fallback eligibility, schema strip, and timeout guard behave safely', async () => {
  assert.equal(shouldFallbackModelError({ status: 404, message: 'not found' }), true);
  assert.equal(shouldFallbackModelError({ status: 504, message: 'timeout' }), true);
  assert.equal(shouldFallbackModelError({ status: 429, message: 'quota' }), true);
  assert.equal(shouldFallbackModelError({ status: 403, message: 'model not available' }), true);
  assert.equal(shouldFallbackModelError({ status: 403, message: 'Requests from referer are blocked' }), false);
  assert.equal(shouldFallbackModelError({ status: 403, message: 'API_KEY_INVALID' }), false);

  const cfg = { systemInstruction: 'base', responseMimeType: 'application/json', responseJsonSchema: { type: 'object' } };
  assert.equal(isSchemaUnsupportedError({ status: 400, message: 'Invalid responseJsonSchema anyOf' }, cfg), true);
  assert.equal(isSchemaUnsupportedError({ status: 400, message: 'API_KEY_INVALID' }, cfg), false);

  const stripped = stripResponseJsonSchema(cfg);
  assert.equal('responseJsonSchema' in stripped, false);
  assert.match(stripped.systemInstruction, /JSON Schema/);

  await assert.rejects(
    () =>
      callWithTimeout(
        (signal) =>
          new Promise((_, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
          }),
        1000,
      ),
    (err: { status?: number }) => err.status === 504,
  );
});

test('buildGenerateParams strips deprecated sampling params and non-text modalities', () => {
  const params = buildGenerateParams({
    systemInstruction: { parts: [{ text: 'system prompt' }] },
    contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
    generationConfig: {
      temperature: 0.3,
      topP: 0.9,
      topK: 40,
      candidateCount: 2,
      responseModalities: ['IMAGE'],
      responseMimeType: 'application/json',
      responseJsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } } },
    },
  });
  assert.ok(params);
  assert.equal(params.config.systemInstruction, 'system prompt');
  assert.equal(params.config.responseMimeType, 'application/json');
  assert.ok(params.config.responseJsonSchema);
  assert.equal('temperature' in params.config, false);
  assert.equal('topP' in params.config, false);
  assert.equal('topK' in params.config, false);
  assert.equal('candidateCount' in params.config, false);
  assert.equal('responseModalities' in params.config, false);
});

test('Carhartt jacket appraises well above 300 yen when brand is identified', () => {
  const res = ruleAnalyze(
    {
      category: 'ジャケット',
      brand: 'Carhartt',
      model: 'デトロイトジャケット',
      material: '綿',
      size: 'L',
      color: '茶',
      damages: [],
      unused: false,
      underwear: false,
      uniform: false,
      wet: false,
    },
    'taste',
  );
  const a = appraise(res, new Date('2026-11-29T00:00:00Z'));
  assert.equal(a.brand?.name, 'Carhartt');
  assert.equal(a.model?.label, 'デトロイトジャケット');
  assert.ok(a.min >= 5000, `expected min >= 5000, got ${a.min}`);
  assert.equal(res.recommendation, 'sell');
});

test('Carhartt duck jacket stays realistic across clean, faded, paint, and distressed conditions', () => {
  const spring = new Date('2026-04-15T00:00:00Z');
  const base = {
    category: 'ジャケット' as const,
    brand: 'Carhartt',
    model: 'ダックジャケット',
    material: '綿100%（ダック地）',
    size: 'L',
    color: '茶',
    unused: false,
    underwear: false,
    uniform: false,
    wet: false,
  };

  // Clean Grade B
  const cleanRes = ruleAnalyze({ ...base, damages: [] }, 'taste');
  const clean = appraise(cleanRes, spring);
  assert.equal(clean.brand?.name, 'Carhartt');
  assert.equal(clean.model?.label, 'ダック');
  assert.equal(clean.conditionProfile, 'patina');
  assert.ok(clean.center >= 12000, `expected clean center >= 12000, got ${clean.center}`);
  assert.equal(cleanRes.recommendation, 'sell');

  // Faded + cuff scuffs ("全体の色あせ" must NOT trigger Grade D or 3000-yen collapse!)
  const fadedRes = ruleAnalyze({ ...base, damages: ['全体の色あせ', '袖口のスレ'] }, 'taste');
  const faded = appraise(fadedRes, spring);
  assert.equal(faded.grade, 'C');
  assert.equal(faded.gradeMult, 0.92);
  assert.ok(faded.gradeNote && faded.gradeNote.includes('味'));
  assert.ok(faded.center >= 11000, `expected faded duck jacket center >= 11000, got ${faded.center}`);
  assert.ok(faded.min >= 8000, `expected faded duck jacket min >= 8000, got ${faded.min}`);
  assert.equal(fadedRes.recommendation, 'sell');

  // Paint splatter (workwear patina)
  const paintRes = ruleAnalyze({ ...base, damages: ['袖にペンキ汚れ'] }, 'taste');
  const paint = appraise(paintRes, spring);
  assert.equal(paint.gradeMult, 0.82);
  assert.ok(paint.center >= 10000, `expected paint duck jacket center >= 10000, got ${paint.center}`);
  assert.equal(paintRes.recommendation, 'sell');

  // Distressed / boro with hole (retains workwear demand instead of 0.25x collapse)
  const boroRes = ruleAnalyze({ ...base, damages: ['肘に破れ', '全体の色あせ'] }, 'taste');
  const boro = appraise(boroRes, spring);
  assert.equal(boro.grade, 'D');
  assert.equal(boro.gradeMult, 0.65);
  assert.ok(boro.center >= 8000, `expected boro duck jacket center >= 8000, got ${boro.center}`);
  assert.equal(boroRes.recommendation, 'sell');

  // Material-only duck cue when model is null still matches duck model
  const matOnly = appraise(ruleAnalyze({ ...base, model: null, damages: ['全体の色あせ'] }, 'taste'), spring);
  assert.equal(matOnly.model?.label, 'ダック');
  assert.ok(matOnly.center >= 11000, `expected material-only duck center >= 11000, got ${matOnly.center}`);
});

test('Levi\'s 501 denim and Barbour waxed jacket resist condition collapse', () => {
  const spring = new Date('2026-04-15T00:00:00Z');
  const levis = appraise(
    ruleAnalyze(
      {
        category: 'パンツ',
        brand: "Levi's",
        model: '501',
        material: 'デニム',
        size: 'W32',
        color: '青',
        damages: ['全体の色落ち', '裾のスレ'],
        unused: false,
        underwear: false,
        uniform: false,
        wet: false,
      },
      'taste',
    ),
    spring,
  );
  assert.equal(levis.conditionProfile, 'patina');
  assert.equal(levis.gradeMult, 0.92);
  assert.ok(levis.center >= 7500, `expected faded Levi's 501 center >= 7500, got ${levis.center}`);

  const barbour = appraise(
    ruleAnalyze(
      {
        category: 'ジャケット',
        brand: 'Barbour',
        model: 'ビデイル',
        material: 'ワックスコットン',
        size: '38',
        color: 'カーキ',
        damages: ['全体の色あせ', '袖口のスレ'],
        unused: false,
        underwear: false,
        uniform: false,
        wet: false,
      },
      'taste',
    ),
    spring,
  );
  assert.equal(barbour.conditionProfile, 'patina');
  assert.equal(barbour.gradeMult, 0.92);
  assert.ok(barbour.center >= 25000, `expected faded Barbour Bedale center >= 25000, got ${barbour.center}`);
});

test('Luxury, designer, outdoor, and street brands reflect realistic market pricing and resilient Grade C', () => {
  const spring = new Date('2026-04-15T00:00:00Z');
  const check = (brand: string, category: 'ジャケット' | 'シャツ', damages: string[], minCenter: number) => {
    const a = appraise(
      ruleAnalyze(
        {
          category,
          brand,
          model: null,
          material: null,
          size: 'M',
          color: '黒',
          damages,
          unused: false,
          underwear: false,
          uniform: false,
          wet: false,
        },
        'taste',
      ),
      spring,
    );
    assert.equal(a.conditionProfile, 'resilient', `${brand} should be resilient`);
    assert.ok(a.center >= minCenter, `${brand} ${category}: expected center >= ${minCenter}, got ${a.center}`);
    return a;
  };

  const tnf = check('THE NORTH FACE', 'ジャケット', ['袖口のスレ'], 11000);
  assert.equal(tnf.gradeMult, 0.82);

  const cdg = check('COMME des GARÇONS', 'ジャケット', ['前身頃のシミ'], 22000);
  assert.equal(cdg.gradeMult, 0.72);

  const ralph = check('POLO RALPH LAUREN', 'シャツ', ['全体の色あせ'], 4200);
  assert.equal(ralph.gradeMult, 0.82);

  const supreme = check('Supreme', 'ジャケット', ['全体の色あせ'], 25000);
  assert.equal(supreme.gradeMult, 0.82);
});

test('Fast fashion and standard brands still discount steeply on damage, and fatal defects always penalize heavily', () => {
  const spring = new Date('2026-04-15T00:00:00Z');
  const uniqlo = appraise(
    ruleAnalyze(
      {
        category: 'ジャケット',
        brand: 'UNIQLO',
        model: null,
        material: 'ポリエステル',
        size: 'M',
        color: '黒',
        damages: ['前身頃のシミ'],
        unused: false,
        underwear: false,
        uniform: false,
        wet: false,
      },
      'taste',
    ),
    spring,
  );
  assert.equal(uniqlo.conditionProfile, 'standard');
  assert.equal(uniqlo.gradeMult, 0.55);
  assert.equal(uniqlo.gradeNote, null);

  // Mold on Carhartt duck jacket MUST drop steeply (0.25x) and avoid selling
  const moldyCarharttRes = ruleAnalyze(
    {
      category: 'ジャケット',
      brand: 'Carhartt',
      model: 'ダックジャケット',
      material: '綿',
      size: 'L',
      color: '茶',
      damages: ['裏地にカビ'],
      unused: false,
      underwear: false,
      uniform: false,
      wet: false,
    },
    'taste',
  );
  const moldyCarhartt = appraise(moldyCarharttRes, spring);
  assert.equal(moldyCarhartt.condition.fatal, true);
  assert.equal(moldyCarhartt.gradeMult, 0.25);
  assert.equal(moldyCarharttRes.recommendation, 'collect');

  // Hydrolysis on THE NORTH FACE MUST drop steeply (0.25x)
  const hydroTnf = appraise(
    ruleAnalyze(
      {
        category: 'ジャケット',
        brand: 'THE NORTH FACE',
        model: null,
        material: 'ナイロン',
        size: 'M',
        color: '黒',
        damages: ['裏地の加水分解・ベタつき'],
        unused: false,
        underwear: false,
        uniform: false,
        wet: false,
      },
      'taste',
    ),
    spring,
  );
  assert.equal(hydroTnf.condition.fatal, true);
  assert.equal(hydroTnf.gradeMult, 0.25);
});

test('No-brand damaged item falls near 300 yen floor', () => {
  const res = ruleAnalyze(
    {
      category: 'その他',
      brand: null,
      model: null,
      material: null,
      size: null,
      color: null,
      damages: ['シミ'],
      unused: false,
      underwear: false,
      uniform: false,
      wet: false,
    },
    'taste',
  );
  const a = appraise(res, new Date('2026-11-29T00:00:00Z'));
  assert.equal(a.min, 300);
});
