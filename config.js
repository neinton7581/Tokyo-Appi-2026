// Firebase 網頁應用程式設定（這些值本來就是公開的，安全靠 Firestore 規則）。
// ai.firebase = true：收據掃描用 Firebase AI Logic（不用金鑰）。
window.APP_CONFIG = {
  firebase: {
    apiKey: 'AIzaSyAnk88Mtx2x3ZOnbCWeIax6UH60pBqGNFk',
    authDomain: 'tokyo-appi-2026.firebaseapp.com',
    projectId: 'tokyo-appi-2026',
    storageBucket: 'tokyo-appi-2026.firebasestorage.app',
    messagingSenderId: '26203083281',
    appId: '1:26203083281:web:200797173315678e1217b0'
  },
  ai: { firebase: true, model: 'gemini-2.5-flash', claudeModel: 'claude-opus-5-5' }
};
