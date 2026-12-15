// ============================================================
//  Summer Housing Swipe – settings
//  Edit this file to change names, the admin PIN, or to connect
//  your Firebase database (see SETUP.md, step 2).
// ============================================================
window.HOUSE_CONFIG = {
  // Everyone who can vote. The first screen shows one button per name.
  people: ["Nate", "Katie", "Krish", "Amisha", "Kate"],

  // The person who can open the Admin dashboard, and the starting PIN.
  // (The PIN can also be changed later from inside the dashboard.)
  admin: "Nate",
  adminPin: "9876",

  // Paste the "firebaseConfig" object from the Firebase console here.
  // While apiKey still says PASTE_..., the site runs in DEMO MODE:
  // votes are only saved in your own browser and nobody else sees them.
  firebase: {
    apiKey: "AIzaSyDYcCA-nFoIgxoYFFeQwgSgJV_lMBQzVD",
    authDomain: "summer-housing.firebaseapp.com",
    projectId: "summer-housing",
    storageBucket: "summer-housing.firebasestorage.app",
    messagingSenderId: "369270555594",
    appId: "1:369270555594:web:6a4c1f72405d91e4b10533"
  }
};
