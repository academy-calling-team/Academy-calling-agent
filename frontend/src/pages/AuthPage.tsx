import { readAcademy, registerPreview, loginPreview, previewLoginNameAvailable } from '../lib/mock-academy';
import type { AccountType } from '../lib/academy-model';
import { registrationErrors } from '../lib/auth-validation';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { submitBackendAuth, useAuth } from '../hooks/useAuth';
import { useToast } from '../hooks/useToast';

export default function AuthPage({ mode }: { mode: 'login' | 'register' }) {
  const register = mode === 'register';
  const { user, ready, error: authError, reload, logout, mockMode, pendingLogin, setPendingLogin } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [accountType, setAccountType] = useState<AccountType>('parent');
  const [loginName, setLoginName] = useState(pendingLogin);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [terms, setTerms] = useState(false);
  const [overseasTransfer, setOverseasTransfer] = useState(false);
  const noticeDialog = useRef<HTMLDialogElement>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [availability, setAvailability] = useState<{ name: string; state: 'checking' | 'available' | 'taken' | 'error' | 'limited' } | null>(null);
  const nameVersion = useRef(0);
  const nameRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    setTouched({});
    setAvailability(null);
    return () => { nameVersion.current++; nameRequest.current?.abort(); };
  }, [mode]);
  const nameStatus = availability?.name === loginName ? availability.state : null;
  const errors = registrationErrors(loginName, password, confirm);
  function touch(field: string) { setTouched((previous) => ({ ...previous, [field]: true })); }
  function fieldError(field: keyof typeof errors) {
    if (!register || !touched[field]) return '';
    return errors[field] || (field === 'login_name' && nameStatus === 'taken' ? '이미 사용 중인 아이디입니다' : '');
  }
  async function checkLoginName() {
    touch('login_name');
    if (!register || errors.login_name) return;
    // Reusing the same result avoids repeated checks when tabbing through the form.
    if (availability?.name === loginName && ['checking', 'available', 'taken'].includes(availability.state)) return;
    const version = ++nameVersion.current;
    nameRequest.current?.abort();
    const controller = new AbortController();
    nameRequest.current = controller;
    const name = loginName;
    setAvailability({ name, state: 'checking' });
    try {
      let available: boolean;
      if (mockMode) available = previewLoginNameAvailable(name);
      else {
        const response = await fetch('/api/auth/login-name-availability', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ login_name: name }), signal: controller.signal,
        });
        if (response.status === 429) {
          if (version === nameVersion.current) setAvailability({ name, state: 'limited' });
          return;
        }
        if (!response.ok) throw new Error('Availability request failed');
        const data = await response.json() as { available?: boolean };
        if (typeof data.available !== 'boolean') throw new Error('Invalid availability response');
        available = data.available;
      }
      if (version === nameVersion.current) setAvailability({ name, state: available ? 'available' : 'taken' });
    } catch {
      if (version === nameVersion.current) setAvailability({ name, state: 'error' });
    }
  }
  if (!ready) {
    return <div className="empty">계정 정보를 확인하고 있어요.</div>;
  }

  if (authError) {
    return (
      <section className="auth-panel">
        <h1>계정 정보를 확인할 수 없어요</h1>
        <p>잠시 후 다시 시도해 주세요.</p>
        <button className="button primary" type="button" onClick={() => void reload()}>
          다시 시도
        </button>
      </section>
    );
  }

  if (user?.registered) {
    return (
      <section className="auth-panel">
        <div className="eyebrow">MY ACCOUNT</div>
        <h1>{user.displayName}님</h1>
        <p>학원의신에 로그인되어 있어요.</p>
        <Link className="button primary" to={user.accountType === 'academy' ? '/academy/manage' : '/tasks'}>
          {user.accountType === 'academy' ? '우리 학원 관리 ↗' : '내 상담 보기 ↗'}
        </Link>
        <button className="logout-button" type="button" onClick={() => void logout()}>
          로그아웃
        </button>
      </section>
    );
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setFormError('');
    if (submitting) return;
    if (register) {
      setTouched({ login_name: true, password: true, confirm_password: true, terms: true, overseas: true });
      if (Object.values(errors).some(Boolean) || nameStatus === 'taken') return;
    }
    if (register && !terms) {
      setFormError('이용약관에 동의해 주세요.');
      return;
    }
    if (register && !overseasTransfer) {
      setFormError('개인정보 국외 이전에 동의해 주세요.');
      return;
    }
    setSubmitting(true);
    try {
      if (mockMode) {
        if (register) registerPreview(loginName, accountType);
        else loginPreview(loginName);
      } else {
        await submitBackendAuth(register ? 'register' : 'login', {
          login_name: loginName,
          password,
          ...(register ? { terms_agreed: terms, overseas_transfer_agreed: overseasTransfer, account_type: accountType } : {}),
        });
      }
      setPendingLogin(loginName);
      setPassword('');
      setConfirm('');
      if (register) {
        setPendingLogin(loginName);
        navigate('/login' + (mockMode ? '?preview=mock' : ''));
        toast.show('가입이 완료되었습니다. 로그인해 주세요.');
      } else {
        setPendingLogin('');
        const identity = await reload();
        const registeredAcademy = mockMode ? !!readAcademy(identity?.userId || '') : identity?.academyRegistrationStatus === 'registered';
        const target = identity?.accountType === 'academy' ? (registeredAcademy ? '/academy/manage' : '/academy/register') : '/';
        navigate(target + (mockMode ? '?preview=mock' : ''));
        toast.show('로그인되었습니다.');
      }
    } catch (err) {
      if (register && (err as { status?: number }).status === 409) {
        nameVersion.current++;
        nameRequest.current?.abort();
        setAvailability({ name: loginName, state: 'taken' });
        touch('login_name');
      }
      setFormError((err as Error).message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="auth-layout">
      <section className="auth-brand">
        <div className="eyebrow">HAKWON AI · YOUR NEXT STEP</div>
        <h2>
          우리 아이의 배움,
          <br />
          더 명확한 답변으로.
        </h2>
        <p>
          학원에 궁금한 내용을 정리하고
          <br />
          나만의 상담 내역을 관리하세요.
        </p>
        <div className="auth-points">
          <span>✓ 계정별 상담 관리</span>
          <span>✓ 필요한 학습 정보만 전달</span>
          <span>✓ 안전한 계정 연결</span>
        </div>
      </section>
      <section className="auth-panel">
        <div className="eyebrow">{register ? 'CREATE ACCOUNT' : 'WELCOME BACK'}</div>
        <h1>{register ? '학원의신과 함께 시작하세요' : '다시 만나 반가워요'}</h1>
        <p>{register ? '아이디와 비밀번호로 회원가입하세요.' : '아이디와 비밀번호를 입력해 주세요.'}</p>
        {mockMode ? <p className="review-notice">미리보기 계정입니다. 비밀번호는 저장하거나 확인하지 않으며 실제 계정과 연결되지 않습니다.</p> : null}
        <form onSubmit={onSubmit}>
          {register ? <fieldset className="account-types"><legend>회원 유형</legend>{(['parent', 'academy'] as const).map((type) => <label key={type}><input type="radio" name="account_type" checked={accountType === type} onChange={() => setAccountType(type)} />{type === 'parent' ? '학부모' : '학원'}</label>)}</fieldset> : null}
          <label className="field">
            아이디
            <input
              name="login_name"
              required
              minLength={3}
              maxLength={32}
              pattern="[a-z][a-z0-9_]{2,31}"
              autoCapitalize="none"
              spellCheck={false}
              autoComplete="username"
              value={loginName}
              onBlur={() => void checkLoginName()}
              disabled={submitting}
              aria-invalid={Boolean(fieldError('login_name'))}
              aria-describedby="login-name-help login-name-error login-name-status"
              onChange={(e) => { nameVersion.current++; nameRequest.current?.abort(); setAvailability(null); setLoginName(e.target.value); setFormError(''); }}
              placeholder="영문 소문자로 시작하는 아이디"
            />
          </label>
          <p id="login-name-help" className="summary-note">3~32자 · 영문 소문자, 숫자, 밑줄(_) 사용</p>
          <p id="login-name-error" className="auth-field-error" aria-live="polite">{fieldError('login_name')}</p>
          {register && !errors.login_name && nameStatus !== 'taken' && nameStatus ? (
            <p id="login-name-status" className="summary-note" role="status">{
              nameStatus === 'checking' ? '아이디 사용 가능 여부를 확인하고 있습니다…'
                : nameStatus === 'available' ? '사용 가능한 아이디입니다.'
                : nameStatus === 'limited' ? '확인 요청이 많습니다. 잠시 후 아이디 칸을 선택했다가 이동해 다시 확인해 주세요.'
                : '아이디 사용 가능 여부를 확인하지 못했습니다. 아이디 칸을 선택했다가 이동해 다시 시도해 주세요.'
            }</p>
          ) : null}
          <label className="field">
            비밀번호
            <div className="password-input">
              <input
                name="password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={12}
                maxLength={128}
                autoComplete={register ? 'new-password' : 'current-password'}
                placeholder="12~128자 비밀번호"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                onBlur={() => touch('password')}
                aria-invalid={Boolean(fieldError('password'))}
                aria-describedby="password-error"
              />
              <button
                type="button"
                aria-label="비밀번호 표시"
                aria-pressed={showPassword}
                onClick={() => setShowPassword((v) => !v)}
              >
                표시
              </button>
            </div>
          </label>
          <p id="password-error" className="auth-field-error" aria-live="polite">{fieldError('password')}</p>
          {register ? (
            <>
              <label className="field">
                비밀번호 확인
                <input
                  name="confirm_password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  minLength={12}
                  maxLength={128}
                  autoComplete="new-password"
                  placeholder="비밀번호를 다시 입력하세요"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                  onBlur={() => touch('confirm_password')}
                  aria-invalid={Boolean(fieldError('confirm_password'))}
                  aria-describedby="confirm-password-error"
                />
              </label>
              <p id="confirm-password-error" className="auth-field-error" aria-live="polite">{fieldError('confirm_password')}</p>
              <label className="auth-terms">
                <input type="checkbox" name="terms_agreed" onBlur={() => touch('terms')} aria-invalid={Boolean(touched.terms && !terms)} aria-describedby="terms-error" required checked={terms} onChange={(e) => setTerms(e.target.checked)} />
                이용약관에 동의합니다. (필수)
              </label>
              <p id="terms-error" className="auth-field-error" aria-live="polite">{touched.terms && !terms ? '이용약관에 동의해 주세요.' : ''}</p>
              <div className="overseas-consent-row">
                <label className="auth-terms">
                  <input
                    type="checkbox"
                    name="overseas_transfer_agreed"
                    onBlur={() => touch('overseas')}
                    aria-invalid={Boolean(touched.overseas && !overseasTransfer)}
                    required
                    checked={overseasTransfer}
                    disabled={submitting}
                    aria-describedby="overseas-transfer-description overseas-error"
                    onChange={(e) => setOverseasTransfer(e.target.checked)}
                  />
                  [필수] 개인정보 국외 이전 동의
                </label>
                <button className="consent-details" type="button" aria-haspopup="dialog" aria-controls="overseas-transfer-dialog" onClick={() => {
                  noticeDialog.current?.showModal();
                  noticeDialog.current?.querySelector('h2')?.focus();
                }}>상세 보기 <span aria-hidden="true">›</span></button>
              </div>
              <p id="overseas-error" className="auth-field-error" aria-live="polite">{touched.overseas && !overseasTransfer ? '개인정보 국외 이전에 동의해 주세요.' : ''}</p>
              <p id="overseas-transfer-description" className="summary-note overseas-summary">
                AI 전화 상담을 위해 통화 음성·텍스트가 국외 서비스로 전송됩니다.<br />
                동의를 거부하면 AI 전화 상담을 이용할 수 없습니다.
              </p>
            </>
          ) : null}
          <p id="auth-form-error" className="auth-error" role="alert" aria-live="polite">
            {formError}
          </p>
          <button className="button primary auth-continue" type="submit" disabled={submitting}>
            {submitting ? (register ? '가입 중…' : '로그인 중…') : register ? '회원가입 ↗' : '로그인 ↗'}
          </button>
        </form>
        <div className="auth-switch">
          {register ? (
            <>
              이미 계정이 있으신가요? <Link to={mockMode ? "/login?preview=mock" : "/login"}>로그인</Link>
            </>
          ) : (
            <>
              처음 이용하시나요? <Link to={mockMode ? "/register?preview=mock" : "/register"}>회원가입</Link>
            </>
          )}
        </div>
      </section>
      {register ? (
        <dialog id="overseas-transfer-dialog" className="overseas-dialog" ref={noticeDialog} aria-labelledby="overseas-dialog-title" aria-describedby="overseas-dialog-intro">
          <div className="overseas-dialog-header">
            <h2 id="overseas-dialog-title" tabIndex={-1}>[필수] 개인정보 국외 이전 동의</h2>
            <button type="button" className="overseas-dialog-close" aria-label="국외 이전 안내 닫기" onClick={() => noticeDialog.current?.close()}>×</button>
          </div>
          <div className="overseas-dialog-body overseas-notice">
            <p id="overseas-dialog-intro">AI 상담원의 통화 진행, 통화 받아쓰기와 결과 정리를 위해, 통화 음성과 통화 내용 텍스트가 아래와 같이 국외로 전송됩니다. 통화 내용에는 문의 시 입력한 학원명, 학생의 학년·과목·수준·거주 지역이 포함될 수 있습니다.</p>
            <ul>
              <li><strong>받는 자:</strong> OpenAI, L.L.C. (미국, 실시간 음성 대화), ElevenLabs Inc. (미국, 통화 받아쓰기), OpenAI OpCo, LLC (미국, 답변 판정), Google Cloud Korea LLC (답변 판정, 처리 국가: 미국 등 Google 시설이 있는 국가). 앞의 두 곳은 통화 플랫폼 한국AI통신을 거쳐 전송됩니다</li>
              <li><strong>연락처:</strong> OpenAI <a href="mailto:dsar@openai.com">dsar@openai.com</a>, ElevenLabs <a href="mailto:privacy@elevenlabs.io">privacy@elevenlabs.io</a>, <a href="https://support.google.com/policies?p=privpol_privts" target="_blank" rel="noopener noreferrer">Google 개인정보 문의</a></li>
              <li><strong>시기와 방법:</strong> 통화 중(음성) 또는 통화 종료 뒤(음성·텍스트), 암호화된 네트워크로 전송</li>
              <li><strong>목적:</strong> 실시간 음성 대화, 통화 받아쓰기, 질문별 답변 판정과 결과 요약</li>
              <li><strong>보유 기간:</strong> OpenAI 남용 감시 기록 최대 30일, ElevenLabs 2년, Google 남용 감시용으로 제한된 기간 보관(일수 비공개)·개발자 로그 7일</li>
            </ul>
            <p>동의를 거부할 수 있으며, 거부하면 AI 전화 상담을 이용할 수 없습니다.</p>
          </div>
          <div className="overseas-dialog-footer">
            <button type="button" className="button primary" onClick={() => noticeDialog.current?.close()}>닫기</button>
          </div>
        </dialog>
      ) : null}
    </div>
  );
}
