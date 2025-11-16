import express from 'express';
import cors from 'cors';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

dotenv.config();

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

app.use(cors());
app.use(express.json());

const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

let supabase = null;
let useDatabase = false;

if (supabaseUrl && supabaseKey) {
  supabase = createClient(supabaseUrl, supabaseKey);
  useDatabase = true;
  console.log('✅ Supabase credentials found - Database mode enabled');
} else {
  console.warn('⚠️  Warning: No Supabase credentials found!');
  console.warn('Server will run in DEMO MODE using in-memory storage only.');
  console.warn('To enable database storage, set SUPABASE_URL and SUPABASE_ANON_KEY in your .env file');
  console.warn('Get your credentials from: https://app.supabase.com -> Your Project -> Settings -> API');
}

// Test Supabase connection on startup
async function testSupabaseConnection() {
  if (!useDatabase || !supabase) {
    console.log('📦 Running in DEMO MODE - Using in-memory storage');
    return;
  }

  try {
    const { error } = await supabase.from('payment_transactions').select('id').limit(1);
    if (error) {
      console.error('❌ Error connecting to Supabase:', error.message);
      console.error('Please ensure:');
      console.error('1. Your Supabase credentials are correct');
      console.error('2. The payment_transactions table exists');
      console.error('3. You have run the migration: supabase/migrations/20251108111343_create_payment_transactions_table.sql');
      console.error('Server will continue in DEMO MODE using in-memory storage.');
      useDatabase = false;
    } else {
      console.log('✅ Successfully connected to Supabase');
    }
  } catch (error) {
    console.error('❌ Error testing Supabase connection:', error.message);
    console.error('Server will continue in DEMO MODE using in-memory storage.');
    useDatabase = false;
  }
}

const PAYMENT_METHODS = ['UPI', 'Card', 'Wallet', 'Net Banking', 'Debit Card', 'Credit Card', 'Crypto', 'BNPL'];
const PAYMENT_STATUS = ['SUCCESS', 'FAILED'];
const GATEWAYS = ['Razorpay', 'PayU', 'Paytm', 'PhonePe', 'Stripe', 'PayPal', 'Amazon Pay', 'Google Pay', 'Apple Pay', 'Instamojo', 'CCAvenue'];
const FAILURE_REASONS = [
  'Insufficient Balance',
  'Gateway Timeout',
  'Network Error',
  'Invalid Card',
  'Transaction Declined',
  'Bank Server Down'
];

const CUSTOMER_NAMES = [
  'Rahul Sharma', 'Priya Patel', 'Amit Kumar', 'Sneha Gupta', 'Vikram Singh',
  'Ananya Reddy', 'Rohan Mehta', 'Kavya Iyer', 'Arjun Desai', 'Neha Kapoor'
];

let isUPIDown = false;
let isCardDown = false;
let isSimulationPaused = false;
let transactionCounter = 1000;
let inMemoryTransactions = []; // Fallback storage when database is unavailable
const MAX_IN_MEMORY_TRANSACTIONS = 1000;
let simulationInterval = null;

function generateTransaction() {
  const method = PAYMENT_METHODS[Math.floor(Math.random() * PAYMENT_METHODS.length)];
  let status = PAYMENT_STATUS[0];

  let failureProbability = 0.15;
  if (isUPIDown && method === 'UPI') {
    failureProbability = 0.75;
  }
  if (isCardDown && method === 'Card') {
    failureProbability = 0.70;
  }

  status = Math.random() < failureProbability ? 'FAILED' : 'SUCCESS';

  const transaction = {
    transaction_id: `TXN${transactionCounter++}`,
    amount: Math.floor(Math.random() * 5000) + 100,
    method,
    status,
    customer_name: CUSTOMER_NAMES[Math.floor(Math.random() * CUSTOMER_NAMES.length)],
    customer_email: `user${Math.floor(Math.random() * 1000)}@example.com`,
    failure_reason: status === 'FAILED' ? FAILURE_REASONS[Math.floor(Math.random() * FAILURE_REASONS.length)] : null,
    gateway: GATEWAYS[Math.floor(Math.random() * GATEWAYS.length)],
    order_id: `ORD${Math.floor(Math.random() * 100000)}`,
    created_at: new Date().toISOString() // Ensure timestamp is included
  };

  return transaction;
}

async function insertTransaction(transaction) {
  // Always store in memory as backup/primary storage
  inMemoryTransactions.unshift(transaction);
  if (inMemoryTransactions.length > MAX_IN_MEMORY_TRANSACTIONS) {
    inMemoryTransactions.pop();
  }

  // Try to save to database if available
  if (useDatabase && supabase) {
    try {
      const { error } = await supabase
        .from('payment_transactions')
        .insert([transaction]);

      if (error) {
        console.error('Error inserting transaction to database:', error.message);
        // Transaction is already stored in memory, so we can continue
      }
    } catch (error) {
      console.error('Error inserting transaction:', error.message);
      // Transaction is already stored in memory, so we can continue
    }
  }
}

function startTransactionSimulation() {
  console.log('🔄 Starting transaction simulation (every 2 seconds)');
  if (simulationInterval) {
    clearInterval(simulationInterval);
  }
  simulationInterval = setInterval(async () => {
    if (isSimulationPaused) {
      return; // Don't generate transactions when paused
    }
    const transaction = generateTransaction();
    await insertTransaction(transaction);
    // Always emit via WebSocket, even if database insert fails
    io.emit('new-transaction', transaction);
    console.log(`📊 Generated transaction: ${transaction.transaction_id} - ${transaction.method} - ${transaction.status}`);
  }, 2000);
}

function pauseSimulation() {
  isSimulationPaused = true;
  console.log('⏸️  Transaction simulation paused');
  io.emit('simulation-status', { isPaused: true });
}

function resumeSimulation() {
  isSimulationPaused = false;
  console.log('▶️  Transaction simulation resumed');
  io.emit('simulation-status', { isPaused: false });
}

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Payment Analytics Server Running' });
});

app.get('/api/analytics/recent', async (req, res) => {
  const minutes = parseInt(req.query.minutes) || 5;
  const timestamp = new Date(Date.now() - minutes * 60 * 1000);

  // Use in-memory transactions if database is not available
  if (!useDatabase || !supabase) {
    const recentTransactions = inMemoryTransactions
      .filter(t => {
        if (t.created_at) {
          return new Date(t.created_at) >= timestamp;
        }
        return true;
      })
      .slice(0, 100);
    return res.json(recentTransactions);
  }

  try {
    const { data, error } = await supabase
      .from('payment_transactions')
      .select('*')
      .gte('created_at', timestamp.toISOString())
      .order('created_at', { ascending: false });

    if (error) {
      console.warn('Database query failed, using in-memory transactions:', error.message);
      // Fallback to in-memory transactions
      const recentTransactions = inMemoryTransactions
        .filter(t => {
          if (t.created_at) {
            return new Date(t.created_at) >= timestamp;
          }
          return true;
        })
        .slice(0, 100);
      return res.json(recentTransactions);
    }

    // If database returns empty but we have in-memory transactions, use them
    if ((!data || data.length === 0) && inMemoryTransactions.length > 0) {
      const recentInMemory = inMemoryTransactions.slice(0, 100);
      return res.json(recentInMemory);
    }

    res.json(data || []);
  } catch (error) {
    console.error('Error fetching recent transactions:', error.message);
    // Fallback to in-memory transactions
    res.json(inMemoryTransactions.slice(0, 100));
  }
});

app.get('/api/analytics/stats', async (req, res) => {
  const minutes = parseInt(req.query.minutes) || 5;
  const timestamp = new Date(Date.now() - minutes * 60 * 1000);

  let transactions = [];

  // Use in-memory transactions if database is not available
  if (!useDatabase || !supabase) {
    transactions = inMemoryTransactions.filter(t => {
      if (t.created_at) {
        return new Date(t.created_at) >= timestamp;
      }
      return true;
    });
  } else {
    try {
      const { data, error } = await supabase
        .from('payment_transactions')
        .select('*')
        .gte('created_at', timestamp.toISOString());

      if (error) {
        console.warn('Database query failed, using in-memory transactions for stats:', error.message);
        // Fallback to in-memory transactions
        transactions = inMemoryTransactions.filter(t => {
          if (t.created_at) {
            return new Date(t.created_at) >= timestamp;
          }
          return true;
        });
      } else {
        transactions = data || [];
        // If database is empty but we have in-memory transactions, use them
        if (transactions.length === 0 && inMemoryTransactions.length > 0) {
          transactions = inMemoryTransactions;
        }
      }
    } catch (error) {
      console.error('Error fetching stats:', error.message);
      // Fallback to in-memory transactions
      transactions = inMemoryTransactions;
    }
  }

  const stats = {
    upi: {
      total: transactions.filter(t => t.method === 'UPI').length,
      success: transactions.filter(t => t.method === 'UPI' && t.status === 'SUCCESS').length,
      failed: transactions.filter(t => t.method === 'UPI' && t.status === 'FAILED').length,
      successRate: 0
    },
    card: {
      total: transactions.filter(t => t.method === 'Card').length,
      success: transactions.filter(t => t.method === 'Card' && t.status === 'SUCCESS').length,
      failed: transactions.filter(t => t.method === 'Card' && t.status === 'FAILED').length,
      successRate: 0
    },
    wallet: {
      total: transactions.filter(t => t.method === 'Wallet').length,
      success: transactions.filter(t => t.method === 'Wallet' && t.status === 'SUCCESS').length,
      failed: transactions.filter(t => t.method === 'Wallet' && t.status === 'FAILED').length,
      successRate: 0
    },
    overall: {
      total: transactions.length,
      success: transactions.filter(t => t.status === 'SUCCESS').length,
      failed: transactions.filter(t => t.status === 'FAILED').length,
      failureRate: 0
    }
  };

  stats.upi.successRate = stats.upi.total > 0 ? (stats.upi.success / stats.upi.total * 100) : 100;
  stats.card.successRate = stats.card.total > 0 ? (stats.card.success / stats.card.total * 100) : 100;
  stats.wallet.successRate = stats.wallet.total > 0 ? (stats.wallet.success / stats.wallet.total * 100) : 100;
  stats.overall.failureRate = stats.overall.total > 0 ? (stats.overall.failed / stats.overall.total * 100) : 0;

  res.json(stats);
});

app.post('/api/simulate/upi-down', (req, res) => {
  try {
    isUPIDown = !isUPIDown;
    console.log(`🔄 UPI Gateway toggled: ${isUPIDown ? 'DOWN' : 'UP'}`);
    io.emit('simulation-update', { type: 'UPI', isDown: isUPIDown });
    res.json({ message: `UPI ${isUPIDown ? 'DOWN' : 'UP'}`, isDown: isUPIDown });
  } catch (error) {
    console.error('Error toggling UPI:', error);
    res.status(500).json({ error: 'Failed to toggle UPI gateway' });
  }
});

app.post('/api/simulate/card-down', (req, res) => {
  try {
    isCardDown = !isCardDown;
    console.log(`🔄 Card Gateway toggled: ${isCardDown ? 'DOWN' : 'UP'}`);
    io.emit('simulation-update', { type: 'Card', isDown: isCardDown });
    res.json({ message: `Card ${isCardDown ? 'DOWN' : 'UP'}`, isDown: isCardDown });
  } catch (error) {
    console.error('Error toggling Card:', error);
    res.status(500).json({ error: 'Failed to toggle Card gateway' });
  }
});

app.get('/api/simulate/status', (req, res) => {
  res.json({ upiDown: isUPIDown, cardDown: isCardDown, isPaused: isSimulationPaused });
});

app.post('/api/simulate/pause', (req, res) => {
  try {
    pauseSimulation();
    res.json({ message: 'Simulation paused', isPaused: true });
  } catch (error) {
    console.error('Error pausing simulation:', error);
    res.status(500).json({ error: 'Failed to pause simulation' });
  }
});

app.post('/api/simulate/resume', (req, res) => {
  try {
    resumeSimulation();
    res.json({ message: 'Simulation resumed', isPaused: false });
  } catch (error) {
    console.error('Error resuming simulation:', error);
    res.status(500).json({ error: 'Failed to resume simulation' });
  }
});

app.post('/api/simulate/toggle', (req, res) => {
  try {
    if (isSimulationPaused) {
      resumeSimulation();
      res.json({ message: 'Simulation resumed', isPaused: false });
    } else {
      pauseSimulation();
      res.json({ message: 'Simulation paused', isPaused: true });
    }
  } catch (error) {
    console.error('Error toggling simulation:', error);
    res.status(500).json({ error: 'Failed to toggle simulation' });
  }
});

app.get('/api/analytics/breakdown', async (req, res) => {
  const minutes = parseInt(req.query.minutes) || 5;
  const method = req.query.method; // 'UPI', 'Card', 'Wallet', or undefined for overall
  const timestamp = new Date(Date.now() - minutes * 60 * 1000);

  let transactions = [];

  // Use in-memory transactions if database is not available
  if (!useDatabase || !supabase) {
    transactions = inMemoryTransactions.filter(t => {
      if (t.created_at) {
        return new Date(t.created_at) >= timestamp;
      }
      return true;
    });
  } else {
    try {
      const { data, error } = await supabase
        .from('payment_transactions')
        .select('*')
        .gte('created_at', timestamp.toISOString());

      if (error) {
        console.warn('Database query failed, using in-memory transactions for breakdown:', error.message);
        transactions = inMemoryTransactions.filter(t => {
          if (t.created_at) {
            return new Date(t.created_at) >= timestamp;
          }
          return true;
        });
      } else {
        transactions = data || [];
        if (transactions.length === 0 && inMemoryTransactions.length > 0) {
          transactions = inMemoryTransactions;
        }
      }
    } catch (error) {
      console.error('Error fetching breakdown:', error.message);
      transactions = inMemoryTransactions;
    }
  }

  // Filter by method if specified
  if (method && method !== 'overall') {
    transactions = transactions.filter(t => t.method === method);
  }

  // Group by gateway
  const gatewayBreakdown = {};
  transactions.forEach(t => {
    if (!gatewayBreakdown[t.gateway]) {
      gatewayBreakdown[t.gateway] = { total: 0, success: 0, failed: 0 };
    }
    gatewayBreakdown[t.gateway].total++;
    if (t.status === 'SUCCESS') {
      gatewayBreakdown[t.gateway].success++;
    } else {
      gatewayBreakdown[t.gateway].failed++;
    }
  });

  // Group failure reasons
  const failureReasons = {};
  transactions.filter(t => t.status === 'FAILED').forEach(t => {
    const reason = t.failure_reason || 'Unknown';
    failureReasons[reason] = (failureReasons[reason] || 0) + 1;
  });

  // Calculate time-based distribution (last 5 minutes, 1 minute intervals)
  const timeDistribution = [];
  for (let i = minutes - 1; i >= 0; i--) {
    const intervalStart = new Date(Date.now() - (i + 1) * 60 * 1000);
    const intervalEnd = new Date(Date.now() - i * 60 * 1000);
    const intervalTransactions = transactions.filter(t => {
      const tDate = new Date(t.created_at);
      return tDate >= intervalStart && tDate < intervalEnd;
    });
    timeDistribution.push({
      minute: i + 1,
      total: intervalTransactions.length,
      success: intervalTransactions.filter(t => t.status === 'SUCCESS').length,
      failed: intervalTransactions.filter(t => t.status === 'FAILED').length,
    });
  }

  // Calculate amount statistics
  const amounts = transactions.map(t => t.amount);
  const totalAmount = amounts.reduce((sum, amt) => sum + amt, 0);
  const successfulAmounts = transactions.filter(t => t.status === 'SUCCESS').map(t => t.amount);
  const successfulTotal = successfulAmounts.reduce((sum, amt) => sum + amt, 0);

  res.json({
    method: method || 'overall',
    period: minutes,
    summary: {
      total: transactions.length,
      success: transactions.filter(t => t.status === 'SUCCESS').length,
      failed: transactions.filter(t => t.status === 'FAILED').length,
      successRate: transactions.length > 0 
        ? (transactions.filter(t => t.status === 'SUCCESS').length / transactions.length * 100) 
        : 100,
      failureRate: transactions.length > 0 
        ? (transactions.filter(t => t.status === 'FAILED').length / transactions.length * 100) 
        : 0,
    },
    gatewayBreakdown,
    failureReasons,
    timeDistribution,
    amountStats: {
      total: totalAmount,
      successful: successfulTotal,
      failed: totalAmount - successfulTotal,
      average: amounts.length > 0 ? totalAmount / amounts.length : 0,
      min: amounts.length > 0 ? Math.min(...amounts) : 0,
      max: amounts.length > 0 ? Math.max(...amounts) : 0,
    },
    transactions: transactions.slice(0, 50), // Return recent 50 transactions for detail view
  });
});

app.get('/api/analytics/trends', async (req, res) => {
  const minutes = parseInt(req.query.minutes) || 30;
  const timestamp = new Date(Date.now() - minutes * 60 * 1000);

  let transactions = [];

  // Use in-memory transactions if database is not available
  if (!useDatabase || !supabase) {
    transactions = inMemoryTransactions.filter(t => {
      if (t.created_at) {
        return new Date(t.created_at) >= timestamp;
      }
      return true;
    });
  } else {
    try {
      const { data, error } = await supabase
        .from('payment_transactions')
        .select('*')
        .gte('created_at', timestamp.toISOString())
        .order('created_at', { ascending: true });

      if (error) {
        console.warn('Database query failed, using in-memory transactions for trends:', error.message);
        transactions = inMemoryTransactions.filter(t => {
          if (t.created_at) {
            return new Date(t.created_at) >= timestamp;
          }
          return true;
        });
      } else {
        transactions = data || [];
        if (transactions.length === 0 && inMemoryTransactions.length > 0) {
          transactions = inMemoryTransactions.filter(t => {
            if (t.created_at) {
              return new Date(t.created_at) >= timestamp;
            }
            return true;
          });
        }
      }
    } catch (error) {
      console.error('Error fetching trends:', error.message);
      transactions = inMemoryTransactions.filter(t => {
        if (t.created_at) {
          return new Date(t.created_at) >= timestamp;
        }
        return true;
      });
    }
  }

  // Determine bucket size based on time range
  // For 30 minutes: 2-minute buckets (15 data points)
  // For 24 hours: 1-hour buckets (24 data points)
  const bucketSizeMinutes = minutes <= 30 ? 2 : 60;
  
  // Create time buckets - ensure ALL time periods are included
  const buckets = [];
  const now = new Date();
  
  // Helper function to round down to nearest bucket boundary
  const roundToBucketBoundary = (date, bucketMinutes) => {
    const rounded = new Date(date);
    rounded.setSeconds(0, 0);
    rounded.setMilliseconds(0);
    
    if (bucketMinutes === 2) {
      // Round down to nearest even minute (e.g., 07:33:45 -> 07:32:00, 07:39:30 -> 07:38:00)
      const currentMinute = rounded.getMinutes();
      rounded.setMinutes(currentMinute - (currentMinute % 2));
    } else if (bucketMinutes === 60) {
      // Round down to nearest hour (e.g., 07:33:45 -> 07:00:00)
      rounded.setMinutes(0);
    }
    
    return rounded;
  };
  
  // Calculate the requested time range (last N minutes from now)
  const rangeStart = new Date(now.getTime() - minutes * 60 * 1000);
  
  // Round the start time DOWN to the nearest bucket boundary
  // This ensures buckets align to clock time (e.g., even minutes: 07:10, 07:12, 07:14)
  const bucketStartTime = roundToBucketBoundary(rangeStart, bucketSizeMinutes);
  
  // Round the current time DOWN, then add one bucket size to include the current period
  // This ensures we show the most recent bucket even if it's partially filled
  const roundedNow = roundToBucketBoundary(now, bucketSizeMinutes);
  const bucketEndTime = new Date(roundedNow.getTime() + bucketSizeMinutes * 60 * 1000);
  
  // Calculate exactly how many buckets we need
  // This ensures we create ALL buckets to cover the full requested time range
  const timeSpanMs = bucketEndTime.getTime() - bucketStartTime.getTime();
  const timeSpanMinutes = timeSpanMs / (60 * 1000);
  const numBuckets = Math.ceil(timeSpanMinutes / bucketSizeMinutes);
  
  // Create buckets for EVERY interval from bucketStartTime to bucketEndTime
  // This guarantees ALL time slots are represented with bars on the graph
  // We use a for loop to ensure we create exactly the right number of buckets
  for (let i = 0; i < numBuckets; i++) {
    const bucketStart = new Date(bucketStartTime.getTime() + i * bucketSizeMinutes * 60 * 1000);
    const bucketEnd = new Date(bucketStart.getTime() + bucketSizeMinutes * 60 * 1000);
    
    // Stop if we've exceeded the end time (safety check)
    if (bucketStart >= bucketEndTime) {
      break;
    }
    
    // Find transactions in this time bucket
    const bucketTransactions = transactions.filter(t => {
      if (!t.created_at) return false;
      const tDate = new Date(t.created_at);
      return tDate >= bucketStart && tDate < bucketEnd;
    });

    const successCount = bucketTransactions.filter(t => t.status === 'SUCCESS').length;
    const failedCount = bucketTransactions.filter(t => t.status === 'FAILED').length;

    // Format time label - show the end time of the bucket (e.g., "07:05", "07:07")
    const timeLabel = bucketEnd.toLocaleTimeString('en-US', { 
      hour: '2-digit', 
      minute: '2-digit', 
      hour12: false 
    });

    // ALWAYS add the bucket, even if it has 0 transactions
    // This ensures EVERY time slot is visible on the graph with a bar (even if height is 0)
    buckets.push({
      time: timeLabel,
      timestamp: bucketEnd.toISOString(),
      success: successCount,
      failed: failedCount,
      total: bucketTransactions.length,
    });
  }
  
  // If no buckets were created (shouldn't happen, but safety check)
  if (buckets.length === 0) {
    const bucketEnd = roundToBucketBoundary(now, bucketSizeMinutes);
    bucketEnd.setTime(bucketEnd.getTime() + bucketSizeMinutes * 60 * 1000);
    buckets.push({
      time: bucketEnd.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false }),
      timestamp: bucketEnd.toISOString(),
      success: 0,
      failed: 0,
      total: 0,
    });
  }
  
  // Sort buckets by timestamp to ensure chronological order (oldest to newest)
  buckets.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

  // Log for debugging - remove in production if needed
  console.log(`[Trends] Created ${buckets.length} buckets for ${minutes} minutes (${bucketSizeMinutes}-min intervals)`);
  console.log(`[Trends] Time range: ${bucketStartTime.toLocaleTimeString()} to ${bucketEndTime.toLocaleTimeString()}`);
  console.log(`[Trends] Bucket times: ${buckets.map(b => b.time).join(', ')}`);

  res.json({
    period: minutes,
    bucketSize: bucketSizeMinutes,
    data: buckets,
  });
});

io.on('connection', (socket) => {
  console.log('✅ Client connected:', socket.id);
  
  // Send current simulation status to newly connected client
  socket.emit('simulation-update', { type: 'UPI', isDown: isUPIDown });
  socket.emit('simulation-update', { type: 'Card', isDown: isCardDown });

  socket.on('disconnect', () => {
    console.log('❌ Client disconnected:', socket.id);
  });
});

const PORT = process.env.PORT || 5000;

httpServer.listen(PORT, async () => {
  console.log(`🚀 Payment Analytics Server running on port ${PORT}`);
  await testSupabaseConnection();
  console.log(`📊 Real-time simulation started`);
  startTransactionSimulation();
});
