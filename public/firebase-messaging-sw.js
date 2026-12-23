importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js');

const EXPECTED_FIREBASE_PROJECT_ID = 'palm-metric-app';
const firebaseConfig = {
  apiKey: 'AIzaSyBmmyvlE3GKl8PVc1LHNBZOsl_MkqCWPlo',
  projectId: EXPECTED_FIREBASE_PROJECT_ID,
  messagingSenderId: '522581928710',
  appId: '1:522581928710:web:993ecee99d938707fc8c87',
};

if (firebaseConfig.projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
  throw new Error(
    'Firebase Messaging configuration error: expected projectId "palm-metric-app".',
  );
}

const app =
  firebase.apps && firebase.apps.length > 0
    ? firebase.app()
    : firebase.initializeApp(firebaseConfig);

if (!app || !app.options || app.options.projectId !== EXPECTED_FIREBASE_PROJECT_ID) {
  throw new Error(
    'Firebase Messaging configuration error: unexpected projectId; expected "palm-metric-app".',
  );
}

const messaging = firebase.messaging(app);

messaging.onBackgroundMessage((payload) => {
  const title = payload.notification?.title || 'Palm Metric | بالم مترك';
  const options = {
    body: payload.notification?.body || 'Your order status has been updated.',
    icon: '/favicon.ico',
    badge: '/favicon.ico',
    dir: 'auto',
  };
  self.registration.showNotification(title, options);
});
