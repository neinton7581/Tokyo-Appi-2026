// Firebase 網頁應用程式設定（這些值本來就是公開的，安全靠 Firestore 規則）。
// 收據掃描不用 Firebase AI Logic（ai.firebase = false）：各自在手機設定貼 Gemini 或 Claude 金鑰。
window.APP_CONFIG = {
  firebase: {
    apiKey: 'AIzaSyAnk88Mtx2x3ZOnbCWeIax6UH60pBqGNFk',
    authDomain: 'tokyo-appi-2026.firebaseapp.com',
    projectId: 'tokyo-appi-2026',
    storageBucket: 'tokyo-appi-2026.firebasestorage.app',
    messagingSenderId: '26203083281',
    appId: '1:26203083281:web:200797173315678e1217b0'
  },
  ai: { firebase: false, model: 'gemini-2.5-flash', claudeModel: 'claude-haiku-5-5' }
};
