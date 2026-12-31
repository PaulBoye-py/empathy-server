console.log('🚀 Starting app.js...');

process.on('uncaughtException', (error) => {
  console.error('💥 CRASH! Uncaught Exception:', error.message);
  console.error('Stack:', error.stack);
  process.exit(1);
});

process.on('unhandledRejection', (reason, promise) => {
  console.error('💥 CRASH! Unhandled Rejection:', reason);
  console.error('Promise:', promise);
  process.exit(1);
});

const serverless = require('serverless-http');
const express = require('express');
const bodyParser = require('body-parser');
const cors = require('cors');
const app = express();
const morgan = require('morgan');
const loggerMiddleware = require('./middleware/loggerMiddleware');
// const sqlRoutes = require('./routes/sqlRoutes')
const mongoRoutes = require('./routes/mongoRoutes')
const paymentRoute = require('./routes/paymentRoute')
const flutterwaveRoute = require('./routes/flutterwaveRoute')
const slackNotificationRoute = require('./routes/slackNotificationRoute')
const { sendSlackNotification } = require('./controllers/slackNotification'); // Replace with the correct path
const mongoController = require('./controllers/mongoController');
const therapistsController = require('./controllers/therapistsController');
const promoCodeController = require('./controllers/promoCodeController');
const authRoutes = require('./routes/authRoutes'); // Import auth routes
const authRoute = require('./routes/authRoutes')
const userRoutes = require('./routes/userRoutes'); // Import user routes
const newUserRoute = require('./routes/newUserRoute')
const middleware = require('./middleware/middleware')
const s3Router = require('./controllers/imageUpload');

//Error Reporting
const errorReportingRoutes = require('./routes/errorReporting');
const paystackRoutes = require('./routes/paystack');
const { errorReportingMiddleware } = require('./middleware/errorReporting');
const { default: mongoose } = require('mongoose');

// SQUAD
const squadRoute = require('./routes/squadRoute');

// APP CONFIG
const appSettingsRoute = require('./routes/appSettingsRoute');

// CRON
const { schedulePaymentSummaryJob } = require('./jobs/paymentSummaryJob');

// KEEP ALIVE AND LOGGING
// Import logging and keep-alive services
const { 
  logger, 
  logServerStart, 
  requestLogger, 
  logError,
  serverLogger 
} = require('./utils/logger');
const { startKeepAlive } = require('./jobs/keepAliveJob');
const healthRoutes = require('./routes/health');
const { initAccessModels } = require('./models/access');
const { requirePermission } = require('./middleware/access');
const accessRoutes = require('./routes/accessRoutes');

// Request logging middleware (add early)
app.use(requestLogger);

// Reject requests that don't arrive via our custom domain. AWS App Runner's
// default *.awsapprunner.com URL stays publicly reachable even after a custom
// domain is attached, and it's a magnet for scanners that hit it directly.
const ALLOWED_HOSTS = ['api.myempathyspace.com'];
app.use((req, res, next) => {
  if (process.env.NODE_ENV === 'production' && !ALLOWED_HOSTS.includes(req.hostname)) {
    return res.status(403).end();
  }
  next();
});

const allowedOrigins = [
    process.env.FRONTENDURL,
    'https://www.myempathyspace.com',
    'https://myempathyspace.com',
    'https://test.myempathyspace.com',
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:5174',
    'http://localhost:5173',
    'http://localhost:5174',
    'https://empathy-space-site-paulboye-py.vercel.app',
    'https://therapist-backend-update.vercel.app',
    'https://therapist-backend-update-paulboyepys-projects.vercel.app',
    'https://admin.myempathyspace.com',
    'https://main.dmotaszbywzfp.amplifyapp.com',
    'https://api.myempathyspace.com',
]
const corsOptions ={
    origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
            callback(null, true);
        } else {
            const err = new Error('Not allowed by CORS');
            err.status = 403;
            callback(err);
        }
    },
    credentials:true,            //access-control-allow-credentials:true
    optionSuccessStatus:200,
    
};

// Connect to MongoDB
const therapistMongoUri = process.env.THERAPISTS_MONGODB_URI;
const usersMongoUri = process.env.USERS_MONGODB_URI;

// Separate connection for therapist database
const therapistConnection = mongoose.createConnection(therapistMongoUri);
therapistConnection.on('connected', () => {
    console.log('Connected to therapist MongoDB');
});
therapistConnection.on('error', (error) => {
    console.error('Error connecting to therapist MongoDB', error);
});

// Separate connection for users database
const usersConnection = mongoose.createConnection(usersMongoUri);
usersConnection.on('connected', () => {
    console.log('Connected to users MongoDB');
});
usersConnection.on('error', (error) => {
    console.error('Error connecting to users MongoDB', error);
});

// Middleware for request logging (Morgan)
// Request log without query strings (they can contain emails or names from
// dashboard searches) and without referrer/user-agent.
morgan.token('path', (req) => (req.originalUrl || req.url || '').split('?')[0]);
app.use(morgan(':remote-addr :method :path :status :res[content-length] - :response-time ms'));

// app.use(loggerMiddleware);



// Middleware
// Body parser middleware
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

app.use(middleware(usersConnection).tokenExtractor)

app.use(express.json());

app.use(cors(corsOptions));

// Admin-only endpoints. These routers are shared with public endpoints the
// website needs (booking create, payment verify, promo lookup by name), so
// the guards live here in one place rather than in each router.
//
// Each admin endpoint needs a specific permission. Signed-in people get their
// permissions from their role (Cognito login) or full access (old login, until
// LEGACY_LOGIN_ENABLED=false). Changes are written to the activity log.
initAccessModels(therapistConnection)
const { userExtractor } = middleware(therapistConnection)
const allow = (permission) => [userExtractor, requirePermission(permission)]

app.post('/api/v1/auth/register', allow('users.manage'))
app.post('/api/v1/users/upload', allow('therapists.edit'))
app.get('/api/v1/booking/bookings', allow('bookings.view'))
app.get('/api/v1/promo/promo_codes', allow('promos.view'))
app.get('/api/v1/promo/promo_codes/by_status/:status', allow('promos.view'))
app.get('/api/v1/promo/promo_codes/:id', allow('promos.view'))
app.post('/api/v1/promo/promo_codes', allow('promos.edit'))
app.put('/api/v1/promo/promo_codes/:id', allow('promos.edit'))
app.delete('/api/v1/promo/promo_codes/:id', allow('promos.delete'))
app.post('/api/v1/professionals/mongo/therapists', allow('therapists.edit'))
app.put('/api/v1/professionals/mongo/therapists/:id', allow('therapists.edit'))
app.delete('/api/v1/professionals/mongo/therapists/:id', allow('therapists.delete'))
app.put('/api/v1/config/settings/:key', allow('settings.edit'))
app.put('/api/v1/config/bookings/:scope', allow('settings.edit'))
app.get('/api/v1/payment/listPayment', allow('payments.view'))
app.post('/api/v1/payment/monitor', allow('payments.view'))
app.use('/api/v1/payment/summary', allow('payments.view'))
app.use('/api/v1/payment/cron', allow('settings.edit'))
app.post('/api/v1/payment/squad/summary/trigger', allow('payments.view'))
app.post('/api/health/keep-alive/*', allow('settings.edit'))

// Users & Access (staff, roles, activity log) for the dashboard
app.use('/api/v1/access', userExtractor, accessRoutes)

// Booking management: offline bookings, stages, sessions (permission per route)
app.use('/api/v1/booking/admin', userExtractor, require('./routes/bookingAdminRoutes')(therapistConnection))

// app.use('/api/v1/professionals', sqlRoutes);

app.use('/api/v1/professionals', therapistsController(therapistConnection))

app.use('/api/v1/promo', promoCodeController(therapistConnection))

app.use('/api/v1/booking', mongoRoutes);

// Internal-only payment check used by the website's server routes
app.use('/api/v1/payment/proof', require('./routes/paymentProofRoute'));

app.use('/api/v1/payment', paystackRoutes);

app.use('/api/v1/payment/squad', squadRoute);

app.use('/api/v1/errors', errorReportingRoutes);

app.use('/api/v1/payment', flutterwaveRoute);

// app.use('/api/v1/slack', slackNotificationRoute);

// Health check routes (IMPORTANT: Must be available for keep-alive)
app.use('/api/health', healthRoutes);

app.use('/api/v1/config', appSettingsRoute(therapistConnection, usersConnection))

app.use('/api/v1/auth', authRoute(therapistConnection))
app.use('/api/v1/users', newUserRoute(therapistConnection))
app.use('/api/v1/users', s3Router)
// app.use('/api/v1/users', userRoutes)
// app.use('/api/v1/users', newUserRoute);


app.get('/', (req, res) => {
  serverLogger.info('🏠 Root endpoint accessed');
  res.json({ 
    message: 'Therapy Hub API Server',
    status: 'running',
    timestamp: new Date().toISOString(),
    version: '1.0.0'
  });
});


// 404 handler
app.use('*', (req, res) => {
  logger.warn('🔍 Route not found', {
    method: req.method,
    url: req.url,
    ip: req.ip
  });
  
  res.status(404).json({
    success: false,
    message: `Route ${req.method} ${req.url} not found`,
    timestamp: new Date().toISOString()
  });
});

// if (process.env.ENVIRONMENT === 'production') {
//     exports.handler = serverless(app);
//   } else {
//     app.listen(4000, () => {
//       console.log(`Server is listening on port 4000.`);
//     });
//   }

// Start the server
// const port = process.env.PORT || 4000;
// app.listen(port, () => {
//     console.log(`Server is listening on port ${port}`);
// });

const PORT = process.env.PORT || 4000;
const server = app.listen(PORT, () => {
  // Log server startup
  logServerStart(PORT, process.env.NODE_ENV || 'development');

  // Start background services after server is running
  setTimeout(() => {
    try {
      // Start keep-alive service for Render free tier
      if (process.env.NODE_ENV === 'production' && process.env.RENDER_SERVICE_NAME) {
        serverLogger.info('🌐 Render deployment detected - starting keep-alive service');
        startKeepAlive();
      } else if (process.env.ENABLE_KEEP_ALIVE === 'true') {
        serverLogger.info('🧪 Keep-alive service enabled via environment variable');
        startKeepAlive();
      } else {
        serverLogger.info('💤 Keep-alive service disabled (not needed for local development)');
      }

      // Start payment summary cron job
      schedulePaymentSummaryJob();

      // Log successful startup
      serverLogger.info('🎉 All services started successfully', {
        port: PORT,
        environment: process.env.NODE_ENV,
        keepAlive: process.env.RENDER_SERVICE_NAME ? 'enabled' : 'disabled',
        paymentSummary: 'enabled'
      });

    } catch (error) {
      logError(error, { context: 'service_startup' });
    }
  }, 2000); // Wait 2 seconds for server to fully initialize
});
schedulePaymentSummaryJob();

app.use(middleware(therapistConnection).unknownEndpoint)
app.use(errorReportingMiddleware);
// app.listen(port, ()=> {
//     console.log('Server is listening at port 4000')
// })