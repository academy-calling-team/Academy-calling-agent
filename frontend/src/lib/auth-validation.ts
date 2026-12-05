export function registrationErrors(loginName: string, password: string, confirm: string) {
  const length = [...password].length;
  return {
    login_name: !loginName ? '아이디를 입력해 주세요.' : !/^[a-z][a-z0-9_]{2,31}$/.test(loginName)
      ? '아이디는 영문 소문자로 시작하는 3~32자의 영문 소문자, 숫자, 밑줄(_)만 사용할 수 있습니다.' : '',
    password: !password ? '비밀번호를 입력해 주세요.' : length < 12 || length > 128 ? '비밀번호는 12~128자로 입력해 주세요.' : '',
    confirm_password: !confirm ? '비밀번호를 다시 입력해 주세요.' : password !== confirm ? '비밀번호가 일치하지 않습니다.' : '',
  };
}
