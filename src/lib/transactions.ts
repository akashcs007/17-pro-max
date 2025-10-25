import { Transaction } from '@/types';
import { authService } from './auth';
import { 
  collection, 
  addDoc, 
  updateDoc, 
  doc, 
  getDoc,
  query,
  where,
  getDocs,
  orderBy,
  Timestamp
} from 'firebase/firestore';
import { db } from './firebase';

class TransactionService {
  private readonly COLLECTION_NAME = 'transactions';

  async createTransaction(sellerEmail: string, amount: number, productDescription: string): Promise<Transaction> {
    const currentUser = authService.getCurrentUser();
    if (!currentUser) {
      throw new Error('User not authenticated');
    }

    if (amount > (currentUser.coinBalance || 0)) {
      throw new Error('Insufficient coin balance');
    }

    // Check if seller exists
    const seller = await authService.getUserByEmail(sellerEmail);
    if (!seller) {
      throw new Error('Seller not found with this email');
    }

    if (seller.id === currentUser.id) {
      throw new Error('Cannot create transaction with yourself');
    }

    const transaction: Omit<Transaction, 'id'> = {
      buyerId: currentUser.id,
      sellerId: seller.id,
      buyerEmail: currentUser.email,
      sellerEmail: sellerEmail,
      amount: amount,
      productDescription: productDescription,
      status: 'pending',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString()
    };

    // Add transaction to Firestore
    const docRef = await addDoc(collection(db, this.COLLECTION_NAME), transaction);

    // Deduct coins from buyer (held in escrow)
    const newCoinBalance = (currentUser.coinBalance || 0) - amount;
    await authService.updateUserBalance(currentUser.id, newCoinBalance, currentUser.cashBalance || 0);

    return {
      id: docRef.id,
      ...transaction
    };
  }

  async handleSellerResponse(transactionId: string, action: 'accept' | 'reject' | 'fulfill' | 'cannot_fulfill'): Promise<void> {
    const transactionRef = doc(db, this.COLLECTION_NAME, transactionId);
    const transactionDoc = await getDoc(transactionRef);
    
    if (!transactionDoc.exists()) {
      throw new Error('Transaction not found');
    }

    const transaction = { id: transactionDoc.id, ...transactionDoc.data() } as Transaction;
    const currentUser = authService.getCurrentUser();
    
    if (!currentUser) {
      throw new Error('User not authenticated');
    }

    // Verify seller
    if (transaction.sellerId !== currentUser.id) {
      throw new Error('Only the seller can perform this action');
    }

    let newStatus = transaction.status;

    switch (action) {
      case 'accept':
        if (transaction.status !== 'pending') {
          throw new Error('Transaction cannot be accepted in current state');
        }
        newStatus = 'accepted';
        break;

      case 'reject':
        if (transaction.status !== 'pending') {
          throw new Error('Transaction cannot be rejected in current state');
        }
        newStatus = 'rejected';
        await this.refundToBuyer(transaction);
        break;

      case 'fulfill':
        if (transaction.status !== 'accepted') {
          throw new Error('Transaction must be accepted first');
        }
        newStatus = 'fulfilled';
        break;

      case 'cannot_fulfill':
        if (transaction.status !== 'accepted') {
          throw new Error('Transaction must be accepted first');
        }
        newStatus = 'cancelled';
        await this.refundToBuyer(transaction);
        break;
    }

    await updateDoc(transactionRef, {
      status: newStatus,
      updatedAt: new Date().toISOString()
    });
  }

  async handleBuyerResponse(transactionId: string, action: 'received' | 'not_received'): Promise<void> {
    const transactionRef = doc(db, this.COLLECTION_NAME, transactionId);
    const transactionDoc = await getDoc(transactionRef);
    
    if (!transactionDoc.exists()) {
      throw new Error('Transaction not found');
    }

    const transaction = { id: transactionDoc.id, ...transactionDoc.data() } as Transaction;
    const currentUser = authService.getCurrentUser();
    
    if (!currentUser) {
      throw new Error('User not authenticated');
    }

    // Verify buyer
    if (transaction.buyerId !== currentUser.id) {
      throw new Error('Only the buyer can perform this action');
    }

    let newStatus = transaction.status;

    switch (action) {
      case 'received':
        if (transaction.status !== 'fulfilled') {
          throw new Error('Product must be marked as sent first');
        }
        newStatus = 'completed';
        // Transfer coins to seller
        await this.transferToSeller(transaction);
        break;

      case 'not_received':
        if (transaction.status !== 'fulfilled') {
          throw new Error('Product must be marked as sent first');
        }
        newStatus = 'disputed';
        break;
    }

    await updateDoc(transactionRef, {
      status: newStatus,
      updatedAt: new Date().toISOString()
    });
  }

  async handleDisputeResponse(transactionId: string, action: 'product_returned' | 'product_not_returned' | 'confirm_return' | 'deny_return'): Promise<void> {
    const transactionRef = doc(db, this.COLLECTION_NAME, transactionId);
    const transactionDoc = await getDoc(transactionRef);
    
    if (!transactionDoc.exists()) {
      throw new Error('Transaction not found');
    }

    const transaction = { id: transactionDoc.id, ...transactionDoc.data() } as Transaction;

    if (transaction.status !== 'disputed') {
      throw new Error('Transaction must be in disputed state');
    }

    let newStatus = transaction.status;

    switch (action) {
      case 'product_returned':
        newStatus = 'disputed';
        break;

      case 'confirm_return':
        newStatus = 'refunded';
        await this.refundToBuyer(transaction);
        break;

      case 'deny_return':
      case 'product_not_returned':
        newStatus = 'query_raised';
        break;
    }

    await updateDoc(transactionRef, {
      status: newStatus,
      updatedAt: new Date().toISOString()
    });
  }

  private async refundToBuyer(transaction: Transaction): Promise<void> {
    // Get buyer's current balance
    const buyerDoc = await getDoc(doc(db, 'users', transaction.buyerId));
    if (!buyerDoc.exists()) return;

    const buyer = buyerDoc.data();
    const newCoinBalance = (buyer.coinBalance || 0) + transaction.amount;
    await authService.updateUserBalance(transaction.buyerId, newCoinBalance, buyer.cashBalance || 0);
  }

  private async transferToSeller(transaction: Transaction): Promise<void> {
    // Get seller's current balance
    const sellerDoc = await getDoc(doc(db, 'users', transaction.sellerId));
    if (!sellerDoc.exists()) return;

    const seller = sellerDoc.data();
    const newCoinBalance = (seller.coinBalance || 0) + transaction.amount;
    await authService.updateUserBalance(transaction.sellerId, newCoinBalance, seller.cashBalance || 0);
  }

  async getUserTransactions(): Promise<Transaction[]> {
    const currentUser = authService.getCurrentUser();
    if (!currentUser) {
      return [];
    }

    const transactionsRef = collection(db, this.COLLECTION_NAME);
    
    // Query for transactions where user is buyer
    const buyerQuery = query(
      transactionsRef,
      where('buyerId', '==', currentUser.id),
      orderBy('createdAt', 'desc')
    );
    
    // Query for transactions where user is seller
    const sellerQuery = query(
      transactionsRef,
      where('sellerId', '==', currentUser.id),
      orderBy('createdAt', 'desc')
    );

    const [buyerSnapshot, sellerSnapshot] = await Promise.all([
      getDocs(buyerQuery),
      getDocs(sellerQuery)
    ]);

    const transactions: Transaction[] = [];
    const transactionIds = new Set<string>();

    // Add buyer transactions
    buyerSnapshot.forEach(doc => {
      if (!transactionIds.has(doc.id)) {
        transactions.push({ id: doc.id, ...doc.data() } as Transaction);
        transactionIds.add(doc.id);
      }
    });

    // Add seller transactions
    sellerSnapshot.forEach(doc => {
      if (!transactionIds.has(doc.id)) {
        transactions.push({ id: doc.id, ...doc.data() } as Transaction);
        transactionIds.add(doc.id);
      }
    });

    // Sort by creation date
    return transactions.sort((a, b) => 
      new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async getTransactionById(id: string): Promise<Transaction | null> {
    const transactionDoc = await getDoc(doc(db, this.COLLECTION_NAME, id));
    
    if (!transactionDoc.exists()) {
      return null;
    }

    return { id: transactionDoc.id, ...transactionDoc.data() } as Transaction;
  }

  // Legacy method for backward compatibility
  async respondToPayment(transactionId: string, response: 'accept' | 'reject'): Promise<void> {
    return this.handleSellerResponse(transactionId, response);
  }
}

export const transactionService = new TransactionService();