import { MoneyTransfer, CoinConversion, TransferFormData, User } from '@/types';
import { authService } from './auth';
import { 
  collection, 
  addDoc, 
  query,
  where,
  getDocs,
  orderBy,
  doc,
  getDoc
} from 'firebase/firestore';
import { db } from './firebase';

const TRANSFERS_COLLECTION = 'transfers';
const CONVERSIONS_COLLECTION = 'conversions';

export const transferService = {
  // Create money transfer in Firestore
  async createTransfer(fromUser: User, formData: TransferFormData): Promise<MoneyTransfer> {
    // Check if sender has sufficient balance
    const requiredBalance = formData.currency === 'coins' ? fromUser.coinBalance : fromUser.cashBalance;
    if (requiredBalance < formData.amount) {
      throw new Error(`Insufficient ${formData.currency} balance`);
    }

    // Find recipient by email
    const recipient = await authService.getUserByEmail(formData.email);
    if (!recipient) {
      throw new Error('Recipient not found with this email');
    }

    if (recipient.id === fromUser.id) {
      throw new Error('Cannot transfer to yourself');
    }

    const newTransfer: Omit<MoneyTransfer, 'id'> = {
      fromUserId: fromUser.id,
      toUserId: recipient.id,
      fromUserEmail: fromUser.email,
      toUserEmail: recipient.email,
      amount: formData.amount,
      currency: formData.currency,
      description: formData.description,
      status: 'completed',
      createdAt: new Date().toISOString()
    };

    // Add transfer to Firestore
    const docRef = await addDoc(collection(db, TRANSFERS_COLLECTION), newTransfer);

    // Process the transfer immediately
    if (formData.currency === 'coins') {
      // Deduct from sender's coins
      await authService.updateUserBalance(fromUser.id, fromUser.coinBalance - formData.amount, fromUser.cashBalance);
      // Add to recipient's coins
      await authService.updateUserBalance(recipient.id, recipient.coinBalance + formData.amount, recipient.cashBalance);
    } else {
      // Deduct from sender's cash
      await authService.updateUserBalance(fromUser.id, fromUser.coinBalance, fromUser.cashBalance - formData.amount);
      // Add to recipient's cash
      await authService.updateUserBalance(recipient.id, recipient.coinBalance, recipient.cashBalance + formData.amount);
    }

    return {
      id: docRef.id,
      ...newTransfer
    };
  },

  // Get transfers for a user from Firestore
  async getUserTransfers(userId: string): Promise<MoneyTransfer[]> {
    const transfersRef = collection(db, TRANSFERS_COLLECTION);
    
    // Query for transfers where user is sender
    const senderQuery = query(
      transfersRef,
      where('fromUserId', '==', userId),
      orderBy('createdAt', 'desc')
    );
    
    // Query for transfers where user is recipient
    const recipientQuery = query(
      transfersRef,
      where('toUserId', '==', userId),
      orderBy('createdAt', 'desc')
    );

    const [senderSnapshot, recipientSnapshot] = await Promise.all([
      getDocs(senderQuery),
      getDocs(recipientQuery)
    ]);

    const transfers: MoneyTransfer[] = [];
    const transferIds = new Set<string>();

    // Add sender transfers
    senderSnapshot.forEach(doc => {
      if (!transferIds.has(doc.id)) {
        transfers.push({ id: doc.id, ...doc.data() } as MoneyTransfer);
        transferIds.add(doc.id);
      }
    });

    // Add recipient transfers
    recipientSnapshot.forEach(doc => {
      if (!transferIds.has(doc.id)) {
        transfers.push({ id: doc.id, ...doc.data() } as MoneyTransfer);
        transferIds.add(doc.id);
      }
    });

    // Sort by creation date
    return transfers.sort((a, b) => 
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }
};

export const conversionService = {
  // Exchange rate: 1 coin = $1 USD
  EXCHANGE_RATE: 1,

  // Convert coins to cash
  async convertCoinsToMoney(user: User, coinAmount: number): Promise<CoinConversion> {
    if (coinAmount <= 0) {
      throw new Error('Amount must be greater than 0');
    }

    if (user.coinBalance < coinAmount) {
      throw new Error('Insufficient coin balance');
    }

    const cashAmount = coinAmount * this.EXCHANGE_RATE;

    const newConversion: Omit<CoinConversion, 'id'> = {
      userId: user.id,
      type: 'coins_to_cash',
      amount: coinAmount,
      convertedAmount: cashAmount,
      exchangeRate: this.EXCHANGE_RATE,
      status: 'completed',
      createdAt: new Date().toISOString()
    };

    // Add conversion to Firestore
    const docRef = await addDoc(collection(db, CONVERSIONS_COLLECTION), newConversion);

    // Process the conversion
    await authService.updateUserBalance(
      user.id, 
      user.coinBalance - coinAmount, 
      user.cashBalance + cashAmount
    );

    return {
      id: docRef.id,
      ...newConversion
    };
  },

  // Convert cash to coins
  async convertMoneyToCoins(user: User, cashAmount: number): Promise<CoinConversion> {
    if (cashAmount <= 0) {
      throw new Error('Amount must be greater than 0');
    }

    if (user.cashBalance < cashAmount) {
      throw new Error('Insufficient cash balance');
    }

    const coinAmount = cashAmount / this.EXCHANGE_RATE;

    const newConversion: Omit<CoinConversion, 'id'> = {
      userId: user.id,
      type: 'cash_to_coins',
      amount: cashAmount,
      convertedAmount: coinAmount,
      exchangeRate: this.EXCHANGE_RATE,
      status: 'completed',
      createdAt: new Date().toISOString()
    };

    // Add conversion to Firestore
    const docRef = await addDoc(collection(db, CONVERSIONS_COLLECTION), newConversion);

    // Process the conversion
    await authService.updateUserBalance(
      user.id, 
      user.coinBalance + coinAmount, 
      user.cashBalance - cashAmount
    );

    return {
      id: docRef.id,
      ...newConversion
    };
  },

  // Get conversions for a user
  async getUserConversions(userId: string): Promise<CoinConversion[]> {
    const conversionsRef = collection(db, CONVERSIONS_COLLECTION);
    const q = query(
      conversionsRef,
      where('userId', '==', userId),
      orderBy('createdAt', 'desc')
    );

    const querySnapshot = await getDocs(q);
    const conversions: CoinConversion[] = [];

    querySnapshot.forEach(doc => {
      conversions.push({ id: doc.id, ...doc.data() } as CoinConversion);
    });

    return conversions;
  }
};