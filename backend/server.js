const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const express = require('express');
const cors = require('cors');

const apiRoutes = require('./routes/api');
const whatsappRoutes = require('./routes/whatsapp');
const { initCronJobs } = require('./services/cron');

const app = express();
const PORT = process.env.PORT || 5000;

app.use(cors());
app.use(express.json());

// Serve Frontend static files (HTML, CSS, JS, Watermarked Images)
app.use(express.static(path.join(__dirname, '../frontend')));

app.use('/api', apiRoutes);
app.use('/api/whatsapp', whatsappRoutes);

// Initialize Background Automation Schedulers
initCronJobs();

app.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🔴 SL News Dashboard Live: http://localhost:${PORT}`);
  console.log(`📂 Backend running from:   ${__dirname}`);
  console.log(`📂 Frontend served from:   ${path.join(__dirname, '../frontend')}`);
  console.log(`====================================================`);
});
