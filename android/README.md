# 베이비픽 안드로이드 앱 (Play 스토어용)

babypick.net을 그대로 여는 안드로이드 앱(Trusted Web Activity)이에요. 화면과 기능은 웹과 같고, 웹을 배포하면 앱도 바로 바뀌어요.

- 패키지 이름: `net.babypick.app`
- 설정: `android/twa-manifest.json` (아이콘·색·시작 주소)
- 스토어 아이콘: `android/play-icon-512.png` (`node scripts/icons.mjs`로 다시 만들어요)

## 처음 한 번: 빌드 도구와 서명 키

1. 빌드 도구: `npx @bubblewrap/cli doctor`를 실행하면 필요한 JDK 17과 안드로이드 SDK를 내려받아 설치해요(약 1GB).
2. 앱 만들기: `android` 폴더에서 `npx @bubblewrap/cli build`
   - 처음에 서명 키(`babypick-release.keystore`)를 만들면서 비밀번호를 물어요. 비밀번호는 직접 입력하고, 키 파일과 비밀번호는 안전한 곳에 따로 보관해요. 잃어버리면 스토어 앱을 업데이트할 수 없어요.
   - 결과물: `app-release-bundle.aab`(Play 스토어 업로드용), `app-release-signed.apk`(휴대폰에 바로 설치해 보기용)
3. 서명 지문 등록: 빌드가 끝나면 나오는 SHA-256 지문(또는 `keytool -list -v -keystore babypick-release.keystore`)을 워커 변수로 넣어요.
   `npx wrangler secret put ANDROID_CERT_SHA256` (Play 앱 서명을 쓰면 Play Console의 '앱 서명 키 인증서' SHA-256도 쉼표로 이어서 넣어요)
   - 그러면 `https://babypick.net/.well-known/assetlinks.json`이 앱을 인증해 주소창 없이 전체 화면으로 열려요.

## Play 스토어 등록

- Play Console 개발자 계정(1회 25달러)으로 앱을 만들고 `.aab`를 올려요.
- 개인정보처리방침 주소: https://babypick.net/privacy/
- 데이터 보안 양식: 계정 정보(이메일), 아기 기록(건강·성장), 사진(선택), 위치(동네 인증, 선택)를 모으고, 전송은 암호화되며 삭제 요청을 받는다고 적어요.
- 대상 연령: 성인 보호자용(아동 대상 앱 아님).

## 버전 올리기

`twa-manifest.json`의 `appVersionCode`(+1)와 `appVersionName`을 올리고 다시 `npx @bubblewrap/cli build`. 웹 기능만 바뀐 경우에는 앱을 다시 올리지 않아도 돼요.
