import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

let server, browser;
const base = 'http://127.0.0.1:5178';
before(async () => {
  server = spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '127.0.0.1', '--port', '5178', '--strictPort'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), stdio: 'ignore',
    env: { ...process.env, ACADEMY_BACKEND_URL: 'https://backend.invalid/shared' },
  });
  for (let n = 0; ; n++) {
    try { if ((await fetch(base)).ok) break; } catch {}
    if (n > 100 || server.exitCode !== null) throw Error('Fixture Vite server did not start');
    await new Promise(r => setTimeout(r, 100));
  }
  browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHANNEL ? { channel: process.env.PLAYWRIGHT_CHANNEL } : {}) });
});
after(async () => { await browser?.close(); server?.kill(); });

const student = { grade: 'M2', subject: 'MATH', level: 'MID', region: '대구 북구 침산동' };
async function fixture(path, { canSubmit = true, loggedIn = true, detail, accountType = 'parent', questionCodes = { shuttle: '통학 차량' } } = {}) {
  const page = await browser.newPage();
  const submissions = [];
  let academy = null;
  await page.route('**/api/**', async route => {
    const req = route.request(), p = new URL(req.url()).pathname;
    await new Promise(r => setTimeout(r, p === '/api/account' ? 150 : 300));
    let data;
    if (p === '/api/account') {
      data = { mode: 'backend', user: loggedIn ? { userId: 'fixture-user', displayName: 'fixture', registered: true,
        accountType, academyRegistrationStatus: academy ? 'registered' : 'unregistered' } : null };
    } else if (p === '/api/auth/login') { loggedIn = true; data = { logged_in: true };
    } else if (p === '/api/auth/register') { submissions.push(req.postDataJSON()); data = { registered: true };
    } else if (p === '/api/my-academy') {
      if (req.method() !== 'GET') {
        submissions.push(req.postDataJSON());
        academy = { ...req.postDataJSON(), academy_id: 'fixture-academy', version: (academy?.version || 0) + 1, updated_at: '2026-11-11T00:00:00Z' };
      }
      await route.fulfill({ status: academy ? (req.method() === 'POST' ? 201 : 200) : 404, json: academy || {} });
      return;
    } else if (p === '/api/auth/login-name-availability') data = { available: true };
    else if (p === '/api/options') data = { grade: ['M2'], subject: ['MATH'], level: ['MID'], regions: [student.region], question_codes: questionCodes };
    else if (p === '/api/academies') data = [{ academy_id: 'fixture-academy', name: '시험 학원', region: student.region, is_mock: false, is_test: false, can_submit: canSubmit }];
    else if (p === '/api/inquiries' && req.method() === 'POST') { submissions.push(req.postDataJSON()); data = { inquiry_id: 'fixture-inquiry', status: 'queued' }; }
    else if (p === '/api/inquiries') data = [{ inquiry_id: 'fixture-inquiry', status: detail?.status || 'completed', created_at: '2026-10-28T00:00:00Z' }];
    else data = { inquiry_id: 'fixture-inquiry', status: 'completed', student, academy: { name: '시험 학원' }, questions: [], attempts: [], result: { answers: [], consult_accepted: true, available_times: ['수요일 3시'] }, ...detail };
    await route.fulfill({ status: p === '/api/account' && !loggedIn ? 401 : 200, json: data });
  });
  await page.goto(base + path);
  return { page, submissions };
}

test('academy account registers through the API, reloads and edits with a version', async () => {
  const { page, submissions } = await fixture('/academy/register', { accountType: 'academy' });
  try {
    await page.getByRole('heading', { name: '우리 학원 정보를 알려주세요' }).waitFor();
    await page.getByLabel('학원명 *', { exact: true }).fill('연동 시험 학원');
    await page.getByLabel('문의받을 전화번호 *', { exact: true }).fill('053-123-4567');
    await page.getByLabel('지역 *', { exact: true }).selectOption(student.region);
    await page.getByRole('button', { name: '시간 1 월요일', exact: true }).click();
    await page.getByRole('button', { name: '학원 등록', exact: true }).click();
    await page.waitForURL('**/academy/manage');
    assert.equal(submissions[0].call_hours[0].day_of_week, 0);
    assert.equal('windows' in submissions[0], false);
    await page.reload();
    await page.getByRole('heading', { name: '우리 학원 정보 관리' }).waitFor();
    assert.equal(await page.getByLabel('학원명 *', { exact: true }).inputValue(), '연동 시험 학원');
    await page.getByLabel('상세 주소', { exact: true }).fill('수정 주소');
    await page.getByRole('checkbox', { name: '매일 24시간 응대 (한국 시간)' }).check();
    await page.getByRole('button', { name: '변경 사항 저장', exact: true }).click();
    await page.waitForFunction(() => document.body.innerText.includes('학원 정보가 저장되었습니다.'));
    assert.equal(submissions[1].version, 1);
    assert.equal(submissions[1].address, '수정 주소');
    assert.equal(submissions[1].always_open, true);
    assert.deepEqual(submissions[1].call_hours, []);
    await page.reload();
    await page.getByRole('heading', { name: '우리 학원 정보 관리' }).waitFor();
    assert.equal(await page.getByRole('checkbox', { name: '매일 24시간 응대 (한국 시간)' }).isChecked(), true);
    assert.equal(new URL(page.url()).search, '');
  } finally { await page.close(); }
});
for (const path of ['/', '/tasks', '/detail/fixture-inquiry']) {
  test(`authenticated direct entry and reload finish loading: ${path}`, async () => {
    const { page } = await fixture(path);
    try {
      for (let i = 0; i < 2; i++) {
        await page.getByText('fixture님').waitFor();
        if (path.startsWith('/detail')) await page.getByRole('link', { name: /내 상담/ }).first().waitFor();
        await page.waitForFunction(() => !document.body.innerText.includes('불러오고') && (document.body.innerText.includes('fixture-inquiry') || document.body.innerText.includes('시험 학원')));
        assert.equal(await page.getByText('상담 내역을 불러오고 있어요.').count(), 0);
        if (i === 0) await page.reload();
      }
    } finally { await page.close(); }
  });
}

test('detail shows question excerpts and the uncertain reason, and accepts legacy answers', async () => {
  const questions = [
    { question_id: 'q1', question_code: 'shuttle' },
    { question_id: 'q2', question_code: 'pickup' },
    { question_id: 'q3', question_code: 'class_time' },
  ];
  const detail = {
    questions,
    result: {
      answers: [
        { ...questions[0], asked: true, answered: false, reason: 'uncertain', source_text: '원장님께 여쭤봐야 해요.' },
        { ...questions[1], asked: true, answered: true, yes_no: true },
        { ...questions[2], asked: false, answered: false, reason: 'not_asked', source_text: null },
      ],
      notes: '다시 문의해 주세요.',
    },
  };
  const { page } = await fixture('/detail/fixture-inquiry', { detail });
  try {
    await page.getByText('학원에서 확정된 답변을 주지 않았습니다.', { exact: false }).waitFor();
    await page.getByText('원장님께 여쭤봐야 해요.', { exact: false }).waitFor();
    await page.getByText('다시 문의해 주세요.').waitFor();
    assert.equal(await page.getByText('학원 발화 원문', { exact: true }).count(), 1);
  } finally { await page.close(); }
});

async function fillInquiry(page) {
  await page.locator('[name=academy_id]').selectOption('fixture-academy');
  for (const k of ['grade', 'subject', 'level', 'region']) await page.locator(`[name=${k}]`).selectOption(student[k]);
  await page.locator('[name=codes]').check();
}

const lessonQuestions = { level_fit: '수준에 맞는 반', vacancy: '남은 자리', class_time: '수업 요일·시간' };
const groupedCatalog = { shuttle: '통학 차량', ...lessonQuestions };

test('one lesson choice submits all three question codes and counts as one item', async () => {
  const { page, submissions } = await fixture('/new', { questionCodes: groupedCatalog });
  try {
    await fillInquiry(page);
    const lesson = page.getByRole('checkbox', { name: /수업 문의/ });
    const count = page.locator('#count-summary');
    await lesson.check();
    assert.equal(await count.textContent(), '2개');
    await lesson.uncheck();
    assert.equal(await count.textContent(), '1개');
    await page.locator('[name=codes][value=shuttle]').uncheck();
    await lesson.check();
    assert.equal(await count.textContent(), '1개');
    await page.locator('[name=real_test_confirm]').check();
    await page.getByRole('button', { name: '상담 접수' }).click();
    await page.waitForURL('**/detail/fixture-inquiry');
    assert.deepEqual(submissions[0].question_codes, Object.keys(lessonQuestions));
  } finally { await page.close(); }
});

test('a partial saved lesson selection does not gain questions on reload', async () => {
  const { page, submissions } = await fixture('/new', { questionCodes: groupedCatalog });
  try {
    const payload = { academy_id: 'fixture-academy', student, question_codes: ['vacancy'] };
    await page.evaluate((payload) => sessionStorage.setItem('hakwon:pending-inquiry', JSON.stringify({
      owner: 'fixture', mode: 'backend', fingerprint: JSON.stringify(payload), key: 'lesson-pending',
    })), payload);
    await page.reload();
    await page.getByRole('checkbox', { name: /수업 문의/ }).waitFor();
    assert.equal(await page.locator('[name=lesson_inquiry]').evaluate((input) => input.indeterminate), true);
    await page.locator('[name=real_test_confirm]').check();
    await page.getByRole('button', { name: '상담 접수' }).click();
    await page.waitForURL('**/detail/fixture-inquiry');
    assert.deepEqual(submissions[0].question_codes, ['vacancy']);
  } finally { await page.close(); }
});

test('registration requires explicit consent and login then loads owned inquiries', async () => {
  const { page, submissions } = await fixture('/register', { loggedIn: false });
  try {
    await page.locator('[name=login_name]').fill('fixture');
    await page.locator('[name=password]').fill('fixture-password-123');
    await page.locator('[name=confirm_password]').fill('fixture-password-123');
    await page.getByRole('button', { name: '회원가입 ↗' }).click();
    assert.equal(submissions.length, 0);
    await page.locator('[name=terms_agreed]').check();
    const overseasConsent = page.getByRole('checkbox', { name: '[필수] 개인정보 국외 이전 동의', exact: true });
    assert.equal(await overseasConsent.isChecked(), false);
    assert.equal(await overseasConsent.getAttribute('aria-describedby'), 'overseas-transfer-description overseas-error');
    await page.getByRole('button', { name: '회원가입 ↗' }).click();
    assert.equal(await overseasConsent.evaluate((input) => input.validity.valueMissing), true);
    assert.equal(submissions.length, 0);
    await overseasConsent.check();
    await page.getByRole('button', { name: '회원가입 ↗' }).click();
    await page.waitForURL('**/login');
    // Client-side navigation can update the URL before React commits the login form.
    await page.getByRole('heading', { name: '다시 만나 반가워요', exact: true }).waitFor();
    await page.locator('[name=overseas_transfer_agreed]').waitFor({ state: 'detached' });
    assert.equal(await page.locator('[name=overseas_transfer_agreed]').count(), 0);
    assert.equal(submissions.length, 1);
    assert.equal(submissions[0].terms_agreed, true);
    assert.equal(submissions[0].overseas_transfer_agreed, true);
    await page.locator('[name=login_name]').fill('fixture');
    await page.locator('[name=password]').fill('fixture-password-123');
    await page.getByRole('button', { name: '로그인 ↗' }).click();
    await page.waitForURL(base + '/');
    await page.getByRole('heading', { name: 'fixture-inquiry' }).waitFor();
  } finally { await page.close(); }
});
test('real call requires recipient confirmation, ready request submits once', async () => {
  const { page, submissions } = await fixture('/new');
  try {
    await fillInquiry(page);
    await page.getByRole('button', { name: '상담 접수' }).click();
    await page.getByText('수신자 준비와 실제 전화 요청을 확인해 주세요.').waitFor();
    assert.equal(submissions.length, 0);
    await page.locator('[name=real_test_confirm]').check();
    await page.getByRole('button', { name: '상담 접수' }).click();
    await page.waitForURL('**/detail/fixture-inquiry');
    assert.equal(submissions.length, 1);
  } finally { await page.close(); }
});
test('unprepared real academy cannot submit', async () => {
  const { page, submissions } = await fixture('/new', { canSubmit: false });
  try {
    await fillInquiry(page);
    assert.equal(await page.getByRole('button', { name: '상담 접수' }).isDisabled(), true);
    assert.equal(submissions.length, 0);
  } finally { await page.close(); }
});

test('question locations survive pending restore, submit and detail display', async () => {
  const detail = { questions: [{ question_id: 'q-location', question_code: 'shuttle', question_label_kr: '통학 차량',
    location: { kind: '학교', name: '침산초등학교' } }] };
  const { page, submissions } = await fixture('/new', { detail });
  try {
    await fillInquiry(page);
    await page.locator('[name=location_shuttle_kind]').selectOption('학교');
    await page.locator('[name=location_shuttle_name]').fill('침산초등학교');
    const payload = { academy_id: 'fixture-academy', student, question_codes: ['shuttle'],
      locations: { shuttle: { kind: '학교', name: '침산초등학교' } } };
    await page.evaluate((payload) => sessionStorage.setItem('hakwon:pending-inquiry', JSON.stringify({
      owner: 'fixture', mode: 'backend', fingerprint: JSON.stringify(payload), key: 'location-pending',
    })), payload);
    await page.reload();
    await page.locator('[name=location_shuttle_name]').waitFor();
    assert.equal(await page.locator('[name=location_shuttle_name]').inputValue(), '침산초등학교');
    await page.locator('[name=real_test_confirm]').check();
    await page.getByRole('button', { name: '상담 접수 ↗', exact: true }).click();
    await page.waitForURL('**/detail/fixture-inquiry');
    await page.getByText('등원 출발지: 학교 · 침산초등학교', { exact: true }).waitFor();
    assert.deepEqual(submissions.at(-1).locations, payload.locations);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  } finally { await page.close(); }
});

test('academy preview registers, saves, reloads, validates overlap and isolates accounts without API traffic', async () => {
  const page = await browser.newPage();
  const requests = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()); });
  try {
    await page.goto(base + '/register?preview=mock');
    await page.getByRole('radio', { name: '학원', exact: true }).check();
    await page.locator('[name=login_name]').fill('academy_fixture');
    await page.locator('[name=password]').fill('fixture-password-123');
    await page.locator('[name=confirm_password]').fill('fixture-password-123');
    await page.locator('[name=terms_agreed]').check();
    await page.locator('[name=overseas_transfer_agreed]').check();
    await page.getByRole('button', { name: '회원가입 ↗' }).click();
    await page.waitForURL('**/login?preview=mock');
    await page.locator('[name=password]').fill('fixture-password-123');
    await page.getByRole('button', { name: '로그인 ↗' }).click();
    await page.waitForURL('**/academy/register?preview=mock');
    await page.getByLabel('학원명 *', { exact: true }).fill('테스트 학원');
    await page.getByLabel('문의받을 전화번호 *', { exact: true }).fill('053-123-4567');
    await page.getByLabel('지역 *', { exact: true }).selectOption('대구 북구 침산동');
    await page.getByRole('button', { name: '시간 1 월요일', exact: true }).click();
    await page.getByRole('button', { name: '학원 등록', exact: true }).click();
    await page.waitForURL('**/academy/manage?preview=mock');
    await page.reload();
    assert.equal(await page.getByLabel('학원명 *', { exact: true }).inputValue(), '테스트 학원');
    await page.getByRole('button', { name: '＋ 시간 추가', exact: true }).click();
    await page.getByRole('button', { name: '시간 2 월요일', exact: true }).click();
    await page.getByRole('button', { name: '변경 사항 저장', exact: true }).click();
    await page.getByRole('alert').filter({ hasText: '겹치지' }).waitFor();
    page.on('dialog', dialog => dialog.accept());
    await page.getByLabel('미리보기 시나리오').selectOption('new');
    await page.waitForURL('**/academy/register?preview=mock');
    assert.equal(await page.getByLabel('학원명 *', { exact: true }).inputValue(), '');
    assert.equal(requests.length, 0);
  } finally { await page.close(); }
});

test('academy reference layout removes simulation and keeps structured preview on desktop and mobile', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  try {
    await page.addInitScript(() => {
      localStorage.setItem('hakwon:academy-preview:v1:session', JSON.stringify({ userId: 'layout-fixture', displayName: '학원 미리보기', registered: true, accountType: 'academy' }));
      localStorage.setItem('hakwon:academy-preview:v1:profile:layout-fixture', JSON.stringify({ name: '침산 배움학원', phone: '053-000-0000', region: '대구 북구 침산동', address: '', classes: [{ subject_code: 'MATH', grade_code: 'M1', level_code: null }, { subject_code: 'ENG', grade_code: 'H1', level_code: 'HIGH' }], windows: [{ days: [0, 1, 2, 3, 4], start: '14:00', end: '18:00' }, { days: [5], start: '10:00', end: '13:00' }] }));
    });
    await page.goto(base + '/academy/manage?preview=mock');
    await page.getByRole('heading', { name: '우리 학원 정보 관리', exact: true }).waitFor();
    assert.equal(await page.locator('details.academy-card').count(), 0);
    assert.equal(await page.getByLabel('과목 일치 점수').count(), 0);
    assert.equal(await page.locator('.academy-simulation').count(), 0);
    await page.screenshot({ path: '/tmp/academy-desktop.png', fullPage: true });
    await page.getByRole('button', { name: '입력 내용 미리보기 →' }).click();
    const preview = page.getByRole('dialog', { name: '입력한 학원 정보' });
    await preview.waitFor();
    assert.equal(await preview.locator('.academy-preview-preference').count(), 2);
    assert.equal(await preview.locator('.academy-preview-schedule').count(), 2);
    await page.screenshot({ path: '/tmp/academy-preview-desktop.png' });
    await page.getByRole('button', { name: '돌아가서 수정' }).click();
    assert.equal(await preview.isVisible(), false);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: '/tmp/academy-mobile.png', fullPage: true });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await page.getByRole('button', { name: '입력 내용 미리보기 →' }).click();
    const headBefore = await preview.locator('.academy-preview-head').boundingBox();
    const footerBefore = await preview.locator('.academy-preview-footer').boundingBox();
    const scrollTop = await preview.locator('.academy-preview-body').evaluate((element) => {
      element.scrollTop = element.scrollHeight;
      return element.scrollTop;
    });
    assert.ok(scrollTop > 0, 'mobile preview content should scroll');
    assert.deepEqual(await preview.locator('.academy-preview-head').boundingBox(), headBefore);
    assert.deepEqual(await preview.locator('.academy-preview-footer').boundingBox(), footerBefore);
    await page.screenshot({ path: '/tmp/academy-preview-mobile.png' });
    assert.equal(await preview.evaluate((element) => element.scrollWidth <= element.clientWidth), true);
    await page.keyboard.press('Escape');
    assert.equal(await preview.isVisible(), false);
  } finally { await page.close(); }
});

for (const labeled of [true, false]) {
  test(`inquiry detail and list display ${labeled ? 'server Korean labels' : 'raw codes when labels are unavailable'}`, async () => {
    const questions = [
      { question_id: 'q-shuttle', question_code: 'shuttle', ...(labeled ? { question_label_kr: '통학 차량 · 서버 표시명' } : {}) },
      { question_id: 'q-unknown', question_code: 'future_question', question_label_kr: null },
      { question_id: 'q-blank', question_code: 'blank_question', question_label_kr: '  ' },
    ];
    const attempts = [
      { call_id: 'call-1', attempt_no: 1, status: 'answered', started_at: '2026-11-12T01:00:00Z', outcome: 'answered', ...(labeled ? { status_label_kr: '통화 중', outcome_label_kr: '연결됨' } : {}) },
      { call_id: 'call-2', attempt_no: 2, status: 'future_status', status_label_kr: null, started_at: '2026-11-12T02:00:00Z', outcome: 'future_outcome', outcome_label_kr: '  ' },
      { call_id: 'call-3', attempt_no: 3, status: 'accepted', status_label_kr: '발신 요청 접수', started_at: '2026-11-12T03:00:00Z', outcome: null, outcome_label_kr: null },
    ];
    const { page } = await fixture('/detail/fixture-inquiry', { detail: { questions, attempts } });
    try {
      const title = '등원 차량';
      for (let i = 0; i < 2; i++) {
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        await page.getByRole('heading', { name: 'future_question', exact: true }).waitFor();
        await page.getByRole('heading', { name: 'blank_question', exact: true }).waitFor();
        const logs = page.locator('.attempts li');
        await logs.first().waitFor();
        assert.equal((await logs.nth(0).locator('p').innerText()).trim(), '#1 · ' + (labeled ? '통화 중' : 'answered'));
        assert.ok((await logs.nth(0).locator('small').innerText()).endsWith(' · ' + (labeled ? '연결됨' : 'answered')));
        assert.equal((await logs.nth(1).locator('p').innerText()).trim(), '#2 · future_status');
        assert.ok((await logs.nth(1).locator('small').innerText()).endsWith(' · future_outcome'));
        assert.equal((await logs.nth(2).locator('small').innerText()).includes(' · '), false);
        if (i === 0) await page.reload();
      }
      await page.goto(base + '/tasks');
      await page.locator('.tags').getByText(title, { exact: true }).waitFor();
      await page.locator('.tags').getByText('future_question', { exact: true }).waitFor();
      await page.locator('.tags').getByText('blank_question', { exact: true }).waitFor();
    } finally { await page.close(); }
  });
}

test('each question separates its AI summary and original quote without fabricating missing text', async () => {
  const questions = ['shuttle', 'pickup', 'level_fit', 'vacancy', 'level_test', 'class_time'].map((question_code, index) => ({
    question_id: `comparison-${index}`, question_code, question_label_kr: `비교 질문 ${index + 1}`,
  }));
  const summary = '침산동에서 차량을 운행합니다.\n승차 장소는 별도 안내합니다.';
  const quote = '네, 침산동 쪽은 차가 다녀요.\n<script>alert("test")</script> ' + '긴 원문'.repeat(80);
  const detail = {
    questions,
    result: {
      summary_text: '전체 상담 요약은 질문별 답변과 별도로 표시합니다.',
      answers: [
        { ...questions[0], asked: true, answered: true, yes_no: true, detail: summary, source_text: quote },
        { ...questions[1], asked: true, answered: true, yes_no: false, detail: '해당 지역 픽업은 제공하지 않습니다.' },
        { ...questions[2], asked: true, answered: false, reason: 'uncertain', detail: '담당자 확인이 필요합니다.', source_text: '담당 선생님께 확인해야 해요.' },
        { ...questions[3], asked: true, answered: false, reason: 'refused', source_text: '정원은 안내해 드릴 수 없어요.' },
        { ...questions[4], asked: false, answered: false, reason: 'not_asked', detail: '  ', source_text: '  ' },
        { ...questions[5], asked: false, answered: false, reason: 'not_asked', detail: null, source_text: null },
      ],
    },
  };
  const { page } = await fixture('/detail/fixture-inquiry', { detail });
  try {
    await page.getByRole('heading', { name: '등원 차량', exact: true }).waitFor();
    const rows = page.locator('.answer');
    assert.equal(await rows.count(), 6);
    assert.deepEqual(await rows.locator('h3').allTextContents(), [
      '등원 차량', '하원 차량', '비교 질문 3', '비교 질문 4', '비교 질문 5', '비교 질문 6',
    ]);
    assert.equal(await rows.nth(0).locator('.answer-summary p').textContent(), summary);
    assert.equal(await rows.nth(0).locator('.answer-source blockquote').textContent(), quote);
    assert.equal(await rows.nth(0).locator('script').count(), 0);
    assert.equal(await rows.nth(1).locator('.answer-summary').count(), 1);
    assert.equal(await rows.nth(1).locator('.answer-source').count(), 0);
    assert.equal(await rows.nth(1).getAttribute('data-answer-kind'), 'no');
    assert.equal(await rows.nth(2).getAttribute('data-answer-kind'), 'unknown');
    assert.equal(await rows.nth(2).locator('.answer-source blockquote').textContent(), '담당 선생님께 확인해야 해요.');
    assert.equal(await rows.nth(3).locator('.answer-summary').count(), 0);
    assert.equal(await rows.nth(3).locator('.answer-source').count(), 1);
    assert.equal(await rows.nth(3).locator('.badge').textContent(), '직접 확인 필요');
    assert.equal(await rows.nth(3).getByRole('region', { name: '안내받은 경로' }).count(), 0);
    for (const index of [4, 5]) {
      assert.equal(await rows.nth(index).locator('.answer-summary, .answer-source').count(), 0);
      assert.equal(await rows.nth(index).getAttribute('data-answer-kind'), 'unknown');
    }
    await page.getByText(detail.result.summary_text, { exact: true }).waitFor();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      if (width === 390) await rows.first().scrollIntoViewIfNeeded();
      await page.screenshot({ path: `/tmp/academy-result-comparison-${width}.png`, fullPage: width !== 390 });
    }
  } finally { await page.close(); }
});

test('detail shows conditional yes and the provided channel for refused answers', async () => {
  const questions = ['shuttle', 'pickup', 'level_fit', 'vacancy', 'level_test'].map((question_code, index) => ({
    question_id: `decision-${index}`, question_code,
  }));
  const condition = '조건: 지정 정류장 이용\r\n사전 신청이 필요합니다.';
  const answers = [
    { ...questions[0], asked: true, answered: true, yes_no: true, detail: condition },
    { ...questions[1], asked: true, answered: true, yes_no: true, detail: '픽업이 가능합니다.\n조건: 둘째 줄은 판정에 반영하지 않습니다.' },
    { ...questions[2], asked: true, answered: false, yes_no: null, reason: 'refused', detail: '전화로는 안내할 수 없습니다.\n안내받은 경로: 학원 홈페이지', source_text: '홈페이지를 확인해 주세요.' },
    { ...questions[3], asked: true, answered: false, yes_no: null, reason: 'refused', detail: '정원은 전화로 안내하지 않습니다.', source_text: '카카오톡으로 문의해 주세요.' },
    { ...questions[4], asked: true, answered: false, yes_no: null, reason: 'refused', detail: '홈페이지에서도 확인하실 수 없습니다.' },
  ];
  const { page } = await fixture('/detail/fixture-inquiry', { detail: { questions, result: { answers } } });
  try {
    const rows = page.locator('.answer');
    await rows.last().waitFor();
    assert.deepEqual(await rows.locator('.badge').allTextContents(), ['조건부 가능', '가능', '직접 확인 필요', '직접 확인 필요', '직접 확인 필요']);
    assert.equal(await rows.nth(0).locator('.answer-summary p').textContent(), condition);
    assert.equal(await rows.nth(2).locator('.answer-guidance p').textContent(), '학원 홈페이지');
    assert.equal(await rows.nth(3).locator('.answer-guidance p').textContent(), '카카오톡으로 문의해 주세요.');
    assert.equal(await rows.nth(3).locator('blockquote').textContent(), answers[3].source_text);
    assert.equal(await rows.nth(4).locator('.answer-guidance').count(), 0);
  } finally { await page.close(); }
});

const retryAttempt = (outcome, attempt_no = 1) => ({
  call_id: `retry-call-${attempt_no}`, attempt_no, status: 'finished', outcome, started_at: '2030-01-02T01:00:00Z',
});
const callbackResult = { answers: [], outcome: 'answered', callback_requested: true, callback_at: '2030-01-02T06:00:00Z', available_times: ['평일 오후 5시'] };
const retryCases = [
  { name: 'answered callback at 3pm KST', detail: { attempts: [retryAttempt('answered')], result: callbackResult }, kind: 'callback', label: '통화 후 재연락 대기', time: true },
  { name: 'answered but no callback metadata', detail: { attempts: [retryAttempt('answered')], result: null }, kind: 'callback', label: '통화 후 재연락 대기' },
  { name: 'callback time on hold', detail: { attempts: [retryAttempt('answered')], result: callbackResult, review_required: true, review_reason: 'callback_time_unknown' }, kind: 'review', label: '재통화 시간 확인 중' },
  { name: 'other review hold is not a failed connection', detail: { review_required: true, review_reason: 'manual_review', attempts: [] }, kind: 'review', label: '재연락 검토 중' },
  ...['no_answer', 'busy', 'machine', 'rejected'].map((outcome) => ({ name: outcome, detail: { attempts: [retryAttempt(outcome)] }, kind: 'not_connected', label: '연결 재시도 대기' })),
  { name: 'legacy data without evidence', detail: { attempts: [], result: null }, kind: 'unknown', label: '재연락 대기' },
  { name: 'new no-answer attempt overrides old callback', detail: { attempts: [retryAttempt('no_answer', 2), retryAttempt('answered')], result: callbackResult }, kind: 'not_connected', label: '연결 재시도 대기' },
  { name: 'new attempt without outcome does not inherit old callback', detail: { attempts: [retryAttempt(null, 2), retryAttempt('answered')], result: callbackResult }, kind: 'unknown', label: '재연락 대기' },
  { name: 'invalid callback time', detail: { attempts: [retryAttempt('answered')], result: { ...callbackResult, callback_at: 'not-a-date' } }, kind: 'callback', label: '통화 후 재연락 대기' },
  { name: 'timezone-less callback time', detail: { attempts: [retryAttempt('answered')], result: { ...callbackResult, callback_at: '2030-01-02T15:00:00' } }, kind: 'callback', label: '통화 후 재연락 대기' },
];
for (const scenario of retryCases) {
  test(`retry waiting distinguishes ${scenario.name}`, async () => {
    const { page } = await fixture('/detail/fixture-inquiry', { detail: { status: 'retry_wait', result: null, ...scenario.detail } });
    try {
      const panel = page.getByRole('region', { name: '재연락 안내' });
      await panel.waitFor();
      assert.equal(await panel.getAttribute('data-retry-kind'), scenario.kind);
      await panel.getByRole('heading', { name: scenario.label, exact: true }).waitFor();
      assert.equal(await panel.locator('.retry-requested-time').count(), scenario.time ? 1 : 0);
      if (scenario.time) {
        assert.ok((await panel.locator('strong').innerText()).includes('오후 3:00:00'));
        await panel.getByText('학원 요청 시간 · 한국 시간', { exact: true }).waitFor();
        assert.equal((await panel.innerText()).includes('오후 5시'), false, 'consultation times are not callback times');
        await page.setViewportSize({ width: 390, height: 844 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
        await panel.scrollIntoViewIfNeeded();
        await page.screenshot({ path: '/tmp/academy-retry-callback-mobile.png' });
      }
      if (scenario.kind === 'review') assert.ok((await panel.innerText()).includes('자동 재발신은 보류'));
      await page.goto(base + '/tasks');
      await page.locator('.task .badge.retry_wait').getByText(scenario.label, { exact: true }).waitFor();
      await page.goto(base + '/');
      await page.locator('.task .badge.retry_wait').getByText(scenario.label, { exact: true }).waitFor();
    } finally { await page.close(); }
  });
}

test('refresh changes retry waiting to completed without retaining a callback schedule', async () => {
  const { page } = await fixture('/detail/fixture-inquiry', { detail: { status: 'retry_wait', attempts: [retryAttempt('answered')], result: callbackResult } });
  try {
    await page.getByRole('region', { name: '재연락 안내' }).waitFor();
    await page.route('**/api/inquiries/fixture-inquiry', route => route.fulfill({ json: {
      inquiry_id: 'fixture-inquiry', status: 'completed', student, academy: { name: '시험 학원', is_mock: false },
      questions: [], attempts: [retryAttempt('answered')], result: callbackResult,
    } }));
    await page.getByRole('button', { name: '새로고침', exact: true }).click();
    await page.getByText('통화 중 요청한 재연락은 결과에 기록되며 별도 확인이 필요합니다.', { exact: true }).waitFor();
    assert.equal(await page.locator('.retry-panel').count(), 0);
    assert.equal((await page.locator('.status-badges').innerText()).trim(), '상담 완료');
  } finally { await page.close(); }
});

test('retry preview scenarios work with an older empty preview cache without API traffic', async () => {
  const page = await browser.newPage();
  const requests = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()); });
  await page.addInitScript(() => sessionStorage.setItem('hakwon:isolated-mock:v1', JSON.stringify({ rows: [], keys: {} })));
  try {
    for (const [id, kind] of [['mock-callback-scheduled', 'callback'], ['mock-retry-no-answer', 'not_connected'], ['mock-callback-unknown', 'review']]) {
      await page.goto(base + '/detail/' + id + '?preview=mock');
      const panel = page.getByRole('region', { name: '재연락 안내' });
      await panel.waitFor();
      assert.equal(await panel.getAttribute('data-retry-kind'), kind);
      if (kind === 'callback') {
        await panel.locator('strong').waitFor();
        assert.ok((await panel.locator('strong').innerText()).includes('오후 3:00:00'));
        await page.setViewportSize({ width: 1440, height: 1000 });
        await panel.scrollIntoViewIfNeeded();
        await page.screenshot({ path: '/tmp/academy-retry-preview-desktop.png' });
      }
    }
    assert.equal(requests.length, 0);
  } finally { await page.close(); }
});

test('academy save locks the form until its response arrives', async () => {
  const { page } = await fixture('/academy/register', { accountType: 'academy' });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  try {
    await page.getByLabel('학원명 *', { exact: true }).fill('저장 시험 학원');
    await page.getByLabel('문의받을 전화번호 *', { exact: true }).fill('053-123-4567');
    await page.getByLabel('지역 *', { exact: true }).selectOption(student.region);
    await page.getByRole('button', { name: '시간 1 월요일', exact: true }).click();
    await page.route('**/api/my-academy', async route => {
      if (route.request().method() === 'GET') return route.fallback();
      await pending;
      await route.fulfill({ status: 201, json: { ...route.request().postDataJSON(), academy_id: 'fixture-academy', version: 1 } });
    });
    const request = page.waitForRequest(r => r.url().endsWith('/api/my-academy') && r.method() === 'POST');
    await page.getByRole('button', { name: '학원 등록', exact: true }).click();
    await request;
    for (const control of await page.locator('form input, form select, form button').all()) {
      assert.equal(await control.isDisabled(), true);
    }
    release();
    await page.waitForURL('**/academy/manage');
    assert.equal(await page.getByLabel('학원명 *', { exact: true }).inputValue(), '저장 시험 학원');
    assert.equal(await page.getByRole('button', { name: '변경 취소', exact: true }).isEnabled(), true);
  } finally { release(); await page.close(); }
});

test('consultation list displays Korean student labels shared with detail', async () => {
  const { page } = await fixture('/tasks');
  try {
    await page.getByText('대구 북구 침산동 · 중학교 2학년 · 수학 · 중급', { exact: true }).waitFor();
  } finally { await page.close(); }
});

test('leaving detail during a pending poll prevents later polling', async () => {
  const { page } = await fixture('/detail/fixture-inquiry', { detail: { status: 'calling' } });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  let calls = 0;
  try {
    await page.getByRole('heading', { name: '시험 학원', exact: true }).waitFor();
    await page.clock.install();
    await page.route('**/api/inquiries/fixture-inquiry', async route => {
      calls++;
      await pending;
      await route.fulfill({ json: { inquiry_id: 'fixture-inquiry', status: 'calling', student, academy: { name: '시험 학원' }, questions: [] } });
    });
    const poll = page.waitForRequest('**/api/inquiries/fixture-inquiry');
    await page.clock.runFor(5000);
    await poll;
    await page.locator('a[href="/new"]').first().click();
    await page.waitForURL('**/new');
    const response = page.waitForResponse('**/api/inquiries/fixture-inquiry');
    release();
    await response;
    await page.clock.runFor(16000);
    assert.equal(calls, 1);
  } finally { release(); await page.close(); }
});

test('evidence dialogue shows ordered speakers, consult evidence and legacy fallback', async () => {
  const questions = ['shuttle', 'pickup', 'vacancy'].map((question_code, i) => ({ question_id: `evidence-${i}`, question_code }));
  const turns = [
    { turn_no: 2, speaker: 'academy', at_ms: 2000, text: '학교 앞에서 등원 차량을 탈 수 있어요.' },
    { turn_no: 1, speaker: 'agent', at_ms: 1000, text: '학교 앞에서 등원 차량을 탈 수 있나요?' },
  ];
  const { page } = await fixture('/detail/fixture-inquiry', { detail: { questions, result: {
    answers: [
      { ...questions[0], answered: true, yes_no: true, source_text: turns[0].text, evidence_dialogue: turns },
      { ...questions[1], answered: true, yes_no: false, source_text: '하원 차량은 운영하지 않습니다.', evidence_dialogue: [] },
      { ...questions[2], answered: false, reason: 'not_asked', detail: '맞는 반이 없다고 해서 묻지 않음' },
    ], consult: { evidence_dialogue: [{ turn_no: 3, speaker: 'academy', at_ms: 3000, text: '오후에 상담 가능합니다.' }] },
  } } });
  try {
    await page.getByRole('heading', { name: '등원 차량', exact: true }).waitFor();
    const rows = page.locator('.answer');
    assert.deepEqual(await rows.nth(0).locator('blockquote').allTextContents(), [turns[1].text, turns[0].text]);
    assert.deepEqual(await rows.nth(0).locator('.evidence-speaker').allTextContents(), ['AI 상담원', '학원']);
    assert.equal(await rows.nth(0).getByRole('heading', { name: '학원 발화 원문' }).count(), 0);
    assert.equal(await rows.nth(1).locator('blockquote').textContent(), '하원 차량은 운영하지 않습니다.');
    assert.equal(await rows.nth(2).locator('.badge').textContent(), '미질문');
    assert.equal(await rows.nth(2).locator('.answer-reason').count(), 0);
    assert.equal(await rows.nth(2).getByRole('heading', { name: '질문하지 않은 이유' }).count(), 1);
    await page.getByText('오후에 상담 가능합니다.', { exact: true }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  } finally { await page.close(); }
});

test('new inquiry normalizes legacy transport names from the server', async () => {
  const { page } = await fixture('/new', { questionCodes: { shuttle: '셔틀 운행', pickup: '픽업 가능 여부' } });
  try {
    await page.getByRole('checkbox', { name: '등원 차량', exact: true }).waitFor();
    await page.getByRole('checkbox', { name: '하원 차량', exact: true }).waitFor();
  } finally { await page.close(); }
});

test('registration validates on blur and updates errors as fields are corrected', async () => {
  const { page } = await fixture('/register', { loggedIn: false });
  try {
    const name = page.locator('[name=login_name]');
    await name.fill('A!');
    await name.blur();
    await page.locator('#login-name-error').filter({ hasText: '3~32자' }).waitFor();
    assert.equal(await name.getAttribute('aria-invalid'), 'true');
    await name.fill('available_name');
    await name.blur();
    assert.equal(await name.getAttribute('aria-invalid'), 'false');
    const password = page.locator('[name=password]');
    await password.fill('short');
    await password.blur();
    await page.locator('#password-error').filter({ hasText: '12~128자' }).waitFor();
    await page.screenshot({ path: '/tmp/signup-validation.png', fullPage: true });
    await password.fill('fixture-password-123');
    assert.equal(await page.locator('#password-error').textContent(), '');
    const confirm = page.locator('[name=confirm_password]');
    await confirm.fill('different-password');
    await confirm.blur();
    await page.locator('#confirm-password-error').filter({ hasText: '일치하지' }).waitFor();
    await confirm.fill('fixture-password-123');
    assert.equal(await page.locator('#confirm-password-error').textContent(), '');
    await password.fill('changed-password-123');
    await page.locator('#confirm-password-error').filter({ hasText: '일치하지' }).waitFor();
  } finally { await page.close(); }
});

test('academy required marks are red and always-open checkbox stays compact', async () => {
  const { page } = await fixture('/academy/register', { accountType: 'academy' });
  try {
    const checkbox = page.getByRole('checkbox', { name: '매일 24시간 응대 (한국 시간)', exact: true });
    await checkbox.waitFor();
    assert.equal(await page.locator('.required-mark').count(), 3);
    assert.equal(await page.locator('.required-mark').first().evaluate(el => getComputedStyle(el).color), 'rgb(180, 35, 24)');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      const box = await checkbox.boundingBox();
      assert.equal(box.width, 18);
      assert.equal(box.height, 18);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: `/tmp/academy-required-${width}.png`, fullPage: true });
    }
    await checkbox.check();
    assert.equal(await checkbox.isChecked(), true);
  } finally { await page.close(); }
});

test('signup checks valid names on blur and shows taken names without submitting registration', async () => {
  const { page, submissions } = await fixture('/register', { loggedIn: false });
  const checks = [];
  try {
    await page.route('**/api/auth/login-name-availability', async route => {
      checks.push(route.request().postDataJSON());
      assert.equal(route.request().method(), 'POST');
      await route.fulfill({ json: { available: checks.at(-1).login_name !== 'taken_name' } });
    });
    const name = page.locator('[name=login_name]');
    await name.fill('A!');
    await name.blur();
    assert.equal(checks.length, 0);
    await name.fill('taken_name');
    await name.blur();
    await page.getByText('이미 사용 중인 아이디입니다', { exact: true }).waitFor();
    assert.equal(await name.getAttribute('aria-invalid'), 'true');
    await page.locator('[name=password]').fill('fixture-password-123');
    await page.locator('[name=confirm_password]').fill('fixture-password-123');
    await page.locator('[name=terms_agreed]').check();
    await page.locator('[name=overseas_transfer_agreed]').check();
    await page.getByRole('button', { name: '회원가입 ↗' }).click();
    assert.equal(submissions.length, 0);
    await name.fill('available_name');
    await name.blur();
    await page.getByText('사용 가능한 아이디입니다.', { exact: true }).waitFor();
    assert.equal(await page.locator('#login-name-error').textContent(), '');
    assert.deepEqual(checks, [{ login_name: 'taken_name' }, { login_name: 'available_name' }]);
    await name.focus();
    await name.blur();
    assert.equal(checks.length, 2);
  } finally { await page.close(); }
});

test('signup availability ignores an older response and reports lookup failure separately', async () => {
  const { page } = await fixture('/register', { loggedIn: false });
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  try {
    await page.route('**/api/auth/login-name-availability', async route => {
      const name = route.request().postDataJSON().login_name;
      if (name === 'old_name') await pending;
      await route.fulfill(name === 'failed_name' ? { status: 503, json: {} }
        : { json: { available: name === 'new_name' } }).catch(() => {});
    });
    const name = page.locator('[name=login_name]');
    await name.fill('old_name');
    const oldRequest = page.waitForRequest('**/api/auth/login-name-availability');
    await name.blur();
    await oldRequest;
    await name.fill('new_name');
    await name.blur();
    await page.getByText('사용 가능한 아이디입니다.', { exact: true }).waitFor();
    release();
    await name.fill('failed_name');
    await name.blur();
    await page.locator('#login-name-status').filter({ hasText: '확인하지 못했습니다' }).waitFor();
    assert.equal(await page.locator('#login-name-error').textContent(), '');
    assert.equal(await name.getAttribute('aria-invalid'), 'false');
  } finally { release(); await page.close(); }
});

test('signup still shows a username conflict returned by final registration', async () => {
  const { page } = await fixture('/register', { loggedIn: false });
  try {
    await page.route('**/api/auth/register', route => route.fulfill({ status: 409, json: { message: '이미 사용 중인 아이디입니다.' } }));
    const name = page.locator('[name=login_name]');
    await name.fill('raced_name');
    await name.blur();
    await page.getByText('사용 가능한 아이디입니다.', { exact: true }).waitFor();
    await page.locator('[name=password]').fill('fixture-password-123');
    await page.locator('[name=confirm_password]').fill('fixture-password-123');
    await page.locator('[name=terms_agreed]').check();
    await page.locator('[name=overseas_transfer_agreed]').check();
    await page.getByRole('button', { name: '회원가입 ↗' }).click();
    await page.locator('#login-name-error').filter({ hasText: '이미 사용 중인 아이디입니다' }).waitFor();
    assert.equal(await name.getAttribute('aria-invalid'), 'true');
    await name.fill('another_name');
    assert.equal(await page.locator('#auth-form-error').textContent(), '');
  } finally { await page.close(); }
});

test('consultation card distinguishes server reasons and preserves explicit answers and evidence', async () => {
  const cases = [
    { reason: 'refused', label: '직접 확인 필요', text: '방문 상담을 안내했습니다.', source: '방문해서 상담받으세요.', guidance: true },
    { reason: 'refused', label: '직접 확인 필요', text: '전화로 안내하지 않습니다.' },
    { reason: 'not_asked', label: '묻지 못함', text: '통화가 끝나 추가 상담을 묻지 못했습니다.' },
    { reason: 'unknown', label: '미확인', text: '추가 상담에 대한 답변이 없습니다.' },
    { reason: 'uncertain', label: '미확인', text: '담당자 확인이 필요합니다.' },
    { accepted: true, label: '가능', expected: '학원에서 추가 상담이 가능하다고 답변했습니다.' },
    { accepted: false, label: '불가', expected: '학원에서 추가 상담이 어렵다고 답변했습니다.' },
    { label: '미확인', expected: '추가 상담 가능 여부는 아직 확인되지 않았습니다.' },
  ];
  for (const sample of cases) {
    const result = { answers: [], consult_accepted: sample.accepted ?? null,
      ...(sample.reason ? { consult: { reason: sample.reason, reason_text: sample.text, source_text: sample.source } } : {}) };
    const { page } = await fixture('/detail/fixture-inquiry', { detail: { result } });
    try {
      const card = page.getByRole('region', { name: '추가 상담 안내', exact: true });
      await card.getByText(sample.label, { exact: true }).waitFor();
      await card.getByText(sample.text || sample.expected, { exact: true }).waitFor();
      assert.equal(await card.getByRole('region', { name: '안내받은 경로', exact: true }).count(), sample.guidance ? 1 : 0);
      if (sample.source) assert.equal(await card.locator('blockquote').textContent(), sample.source);
    } finally { await page.close(); }
  }
});

test('consultation direct-confirmation preview works with old cache and fits report screenshots', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const requests = [];
  page.on('request', request => { if (new URL(request.url()).pathname.startsWith('/api/')) requests.push(request.url()); });
  try {
    await page.addInitScript(() => {
      sessionStorage.setItem('hakwon:isolated-mock:v1', JSON.stringify({ rows: [], keys: {} }));
    });
    await page.goto(base + '/detail/mock-consult-refused?preview=mock');
    const card = page.getByRole('region', { name: '추가 상담 안내', exact: true });
    await card.getByText('직접 확인 필요', { exact: true }).waitFor();
    await card.getByRole('region', { name: '안내받은 경로', exact: true }).getByText('방문해서 상담받으세요.', { exact: true }).waitFor();
    assert.equal(await card.locator('.evidence-dialogue li').count(), 2);
    assert.equal(await card.getByText('추가 상담 가능 여부는 아직 확인되지 않았습니다.', { exact: true }).count(), 0);
    assert.equal(await card.getByText('가능한 시간이며 예약 확정이 아닙니다.', { exact: true }).count(), 0);
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: `/tmp/consult-refused-${width}.png`, fullPage: true });
    }
    await page.reload();
    await card.getByText('직접 확인 필요', { exact: true }).waitFor();
    assert.equal(requests.length, 0);
  } finally { await page.close(); }
});

test('registration displays the complete PR94 notice in a compact, accessible dialog', async () => {
  const { page, submissions } = await fixture('/register', { loggedIn: false });
  try {
    const consent = page.getByRole('checkbox', { name: '[필수] 개인정보 국외 이전 동의', exact: true });
    await consent.waitFor();
    const details = page.getByRole('button', { name: '상세 보기', exact: true });
    const dialog = page.getByRole('dialog', { name: '[필수] 개인정보 국외 이전 동의', exact: true });
    assert.equal(await dialog.count(), 0);
    assert.equal(await consent.isChecked(), false);
    await page.locator('[name=login_name]').fill('notice_fixture');
    await page.locator('[name=password]').fill('fixture-password-123');
    await page.locator('[name=confirm_password]').fill('fixture-password-123');
    await details.click();
    await dialog.waitFor();
    const notice = dialog.locator('.overseas-dialog-body');
    assert.equal(await notice.locator('li').count(), 5);
    for (const text of ['OpenAI, L.L.C.', 'ElevenLabs Inc.', 'OpenAI OpCo, LLC', 'Google Cloud Korea LLC',
      '통화 플랫폼 한국AI통신을 거쳐 전송됩니다', 'OpenAI 남용 감시 기록 최대 30일', 'ElevenLabs 2년', '개발자 로그 7일',
      '동의를 거부할 수 있으며, 거부하면 AI 전화 상담을 이용할 수 없습니다.']) {
      assert.ok((await notice.innerText()).includes(text), text);
    }
    assert.equal(await notice.getByRole('link', { name: 'dsar@openai.com', exact: true }).getAttribute('href'), 'mailto:dsar@openai.com');
    assert.equal(await notice.getByRole('link', { name: 'privacy@elevenlabs.io', exact: true }).getAttribute('href'), 'mailto:privacy@elevenlabs.io');
    assert.equal(await notice.locator('a').last().getAttribute('href'), 'https://support.google.com/policies?p=privpol_privts');
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const header = await dialog.locator('.overseas-dialog-header').boundingBox();
      const footer = await dialog.locator('.overseas-dialog-footer').boundingBox();
      const scroll = await notice.evaluate(element => {
        element.scrollTop = element.scrollHeight;
        return { top: element.scrollTop, height: element.clientHeight, total: element.scrollHeight };
      });
      assert.equal(scroll.top > 0, scroll.total > scroll.height);
      assert.deepEqual(await dialog.locator('.overseas-dialog-header').boundingBox(), header);
      assert.deepEqual(await dialog.locator('.overseas-dialog-footer').boundingBox(), footer);
      assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflow), 'hidden');
      await notice.evaluate(element => { element.scrollTop = 0; });
      await page.screenshot({ path: `/tmp/signup-pr94-dialog-${width}.png` });
    }
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await details.evaluate(element => element === document.activeElement), true);
    assert.equal(await consent.isChecked(), false);
    assert.equal(await page.locator('[name=login_name]').inputValue(), 'notice_fixture');
    assert.equal(await page.locator('[name=password]').inputValue(), 'fixture-password-123');
    assert.equal(await page.locator('[name=confirm_password]').inputValue(), 'fixture-password-123');
    assert.equal(submissions.length, 0);
    await consent.check();
    await details.click();
    await dialog.getByRole('button', { name: '닫기', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await consent.isChecked(), true);
    await details.click();
    await dialog.getByRole('button', { name: '국외 이전 안내 닫기', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.screenshot({ path: `/tmp/signup-compact-${width}.png`, fullPage: true });
    }
  } finally { await page.close(); }
});
