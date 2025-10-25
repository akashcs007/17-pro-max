import { User } from '@/types';
import { 
  signInWithEmailAndPassword, 
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
  User as FirebaseUser,
  FirebaseError
} from 'firebase/auth';
import { 
  doc, 
  getDoc, 
  setDoc, 
  updateDoc,
  collection,
  query,
  where,
  getDocs
} from 'firebase/firestore';
import { auth, db } from './firebase';

const CURRENT_USER_KEY = 'payment_app_current_user';

export const authService = {
  // Register new user with Firebase Auth and Firestore
  async register(email: string, password: string, name: string, phone?: string): Promise<User> {
    try {
      // Create Firebase Auth user
      const userCredential = await createUserWithEmailAndPassword(auth, email, password);
      const firebaseUser = userCredential.user;

      // Create user document in Firestore
      const newUser: User = {
        id: firebaseUser.uid,
        email,
        name,
        phone,
        coinBalance: 1000, // Starting balance
        cashBalance: 100,  // Starting balance
        createdAt: new Date().toISOString()
      };

      await setDoc(doc(db, 'users', firebaseUser.uid), newUser);
      this.setCurrentUser(newUser);
      
      return newUser;
    } catch (error) {
      const firebaseError = error as FirebaseError;
      if (firebaseError.code === 'auth/email-already-in-use') {
        throw new Error('User already exists with this email');
      }
      throw new Error(firebaseError.message || 'Registration failed');
    }
  },

  // Login user with Firebase Auth
  async login(email: string, password: string): Promise<User> {
    try {
      const userCredential = await signInWithEmailAndPassword(auth, email, password);
      const firebaseUser = userCredential.user;

      // Get user data from Firestore
      const userDoc = await getDoc(doc(db, 'users', firebaseUser.uid));
      
      if (!userDoc.exists()) {
        throw new Error('User data not found');
      }

      const user = userDoc.data() as User;
      this.setCurrentUser(user);
      return user;
    } catch (error) {
      const firebaseError = error as FirebaseError;
      if (firebaseError.code === 'auth/user-not-found' || firebaseError.code === 'auth/wrong-password' || firebaseError.code === 'auth/invalid-credential') {
        throw new Error('Invalid email or password');
      }
      throw new Error(firebaseError.message || 'Login failed');
    }
  },

  // Set current user in localStorage (for quick access)
  setCurrentUser(user: User): void {
    localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(user));
  },

  // Get current user from localStorage
  getCurrentUser(): User | null {
    const userData = localStorage.getItem(CURRENT_USER_KEY);
    return userData ? JSON.parse(userData) : null;
  },

  // Get current user from Firestore (fresh data)
  async getCurrentUserFromDB(): Promise<User | null> {
    const currentUser = auth.currentUser;
    if (!currentUser) return null;

    const userDoc = await getDoc(doc(db, 'users', currentUser.uid));
    if (!userDoc.exists()) return null;

    const user = userDoc.data() as User;
    this.setCurrentUser(user); // Update localStorage cache
    return user;
  },

  // Logout
  async logout(): Promise<void> {
    await signOut(auth);
    localStorage.removeItem(CURRENT_USER_KEY);
  },

  // Update user balance in Firestore
  async updateUserBalance(userId: string, newCoinBalance: number, newCashBalance: number): Promise<void> {
    const userRef = doc(db, 'users', userId);
    
    await updateDoc(userRef, {
      coinBalance: newCoinBalance,
      cashBalance: newCashBalance
    });

    // Update current user cache if it's the same user
    const currentUser = this.getCurrentUser();
    if (currentUser && currentUser.id === userId) {
      currentUser.coinBalance = newCoinBalance;
      currentUser.cashBalance = newCashBalance;
      this.setCurrentUser(currentUser);
    }
  },

  // Get user by email from Firestore
  async getUserByEmail(email: string): Promise<User | null> {
    const usersRef = collection(db, 'users');
    const q = query(usersRef, where('email', '==', email));
    const querySnapshot = await getDocs(q);

    if (querySnapshot.empty) return null;

    return querySnapshot.docs[0].data() as User;
  },

  // Listen to auth state changes
  onAuthStateChange(callback: (user: User | null) => void): () => void {
    return onAuthStateChanged(auth, async (firebaseUser: FirebaseUser | null) => {
      if (firebaseUser) {
        const userDoc = await getDoc(doc(db, 'users', firebaseUser.uid));
        if (userDoc.exists()) {
          const user = userDoc.data() as User;
          this.setCurrentUser(user);
          callback(user);
        } else {
          callback(null);
        }
      } else {
        localStorage.removeItem(CURRENT_USER_KEY);
        callback(null);
      }
    });
  }
};