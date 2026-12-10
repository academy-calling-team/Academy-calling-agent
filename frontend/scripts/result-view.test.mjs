import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answerView, questionLabel } from '../src/lib/inquiry-model.ts';

test('skipped questions explain the supplied reason without implying a negative answer', () => {
  for (const question_code of ['vacancy', 'class_time']) {
    const view = answerView({ question_id: question_code, question_code, asked: false,
      answered: false, reason: 'not_asked', detail: '맞는 반이 없다고 해서 묻지 않음' });
    assert.equal(view.kind, 'unknown');
    assert.equal(view.label, '미질문');
    assert.equal(view.reason, '');
    assert.equal(view.detail, '맞는 반이 없다고 해서 묻지 않음');
  }
  assert.equal(answerView({ reason: 'not_asked', detail: ' ' }).reason, '이 질문을 아직 묻지 못했습니다.');
  assert.equal(answerView({ answered: true, yes_no: false }).label, '불가');
});

test('transport labels are consistent with old, missing and new server labels', () => {
  for (const label of [null, '', '셔틀 운행', '통학 차량', '등원 차량']) assert.equal(questionLabel('shuttle', label), '등원 차량');
  for (const label of [null, '픽업', '픽업 가능 여부', '하원 차량']) assert.equal(questionLabel('pickup', label), '하원 차량');
  assert.equal(questionLabel('level_fit', ' 수준에 맞는 반 '), '수준에 맞는 반');
  assert.equal(questionLabel('future_code'), 'future_code');
});

test('demo scenarios remain available with an older preview cache', async () => {
  const previousStorage = globalThis.sessionStorage;
  globalThis.sessionStorage = { getItem: () => JSON.stringify({ rows: [], keys: {} }) };
  try {
    const { mockRequest } = await import('../src/lib/mock-inquiries.ts');
    const evidence = await mockRequest('/api/inquiries/mock-evidence');
    assert.ok(evidence.result.answers.some(answer => answer.evidence_dialogue?.length));
    assert.ok(evidence.result.consult.evidence_dialogue.length);
    const consult = await mockRequest('/api/inquiries/mock-consult-refused');
    assert.equal(consult.result.consult.reason, 'refused');
    assert.equal(consult.result.consult_accepted, null);
    assert.equal(consult.result.consult.source_text, '방문해서 상담받으세요.');
    const noClass = await mockRequest('/api/inquiries/mock-no-class');
    const skipped = noClass.result.answers.filter(answer => answer.reason === 'not_asked');
    assert.deepEqual(skipped.map(answer => answer.question_code), ['vacancy', 'class_time']);
    assert.ok(skipped.every(answer => !answer.answered && !answer.evidence_dialogue && answer.detail === '맞는 반이 없다고 해서 묻지 않음'));
  } finally {
    if (previousStorage === undefined) delete globalThis.sessionStorage;
    else globalThis.sessionStorage = previousStorage;
  }
});

test('consultation reuses answer rules while distinguishing unasked and explicit answers', async () => {
  const { consultView } = await import('../src/lib/inquiry-model.ts');
  const reasonText = '통화가 종료되어 추가 상담을 묻지 못했습니다.';
  assert.equal(consultView({ consult: { reason: 'not_asked', reason_text: reasonText } }).label, '묻지 못함');
  assert.equal(consultView({ consult: { reason: 'not_asked', reason_text: reasonText } }).detail, reasonText);
  for (const reason of ['unknown', 'uncertain', null, 'future_reason']) {
    assert.equal(consultView({ consult: { reason } }).label, '미확인');
  }
  assert.equal(consultView(null).label, '미확인');
  const visit = consultView({ consult: { reason: 'refused', source_text: '방문해서 상담받으세요.' } });
  assert.equal(visit.label, '직접 확인 필요');
  assert.equal(visit.guidance, '방문해서 상담받으세요.');
  assert.equal(consultView({ consult: { reason: 'refused' } }).guidance, undefined);
  assert.equal(consultView({ consult: { reason: 'refused', source_text: '홈페이지에서도 확인하실 수 없습니다.' } }).guidance, undefined);
  const evidence = { reason: 'refused', evidence_dialogue: [{ speaker: 'academy', text: '카카오톡으로 문의해 주세요.' }] };
  assert.equal(consultView({ consult: evidence }).guidance, '카카오톡으로 문의해 주세요.');
  evidence.evidence_dialogue[0].speaker = 'agent';
  assert.equal(consultView({ consult: evidence }).guidance, undefined);
  assert.equal(consultView({ consult_accepted: true, consult: { reason: 'refused' } }).label, '가능');
  assert.equal(consultView({ consult_accepted: false, consult: { reason: 'unknown' } }).label, '불가');
});
