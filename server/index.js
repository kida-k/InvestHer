import path from 'path';
import dotenv from 'dotenv';
import express from 'express';
import cors from 'cors';
import { analyzeFinances } from './financeService.js';

const rootEnvPath = path.resolve(process.cwd(), '..', '.env');
const serverEnvPath = path.resolve(process.cwd(), '.env');

dotenv.config({ path: rootEnvPath });
dotenv.config({ path: serverEnvPath });

const app = express();
const port = process.env.PORT || 4000;

app.use(cors());
app.use(express.json());

app.get('/api/hello', (req, res) => {
  res.json({ message: 'Hello from InvestHer Node.js backend!' });
});

app.post('/api/analyze-finances', async (req, res) => {
  try {
    const analysis = await analyzeFinances(req.body);
    res.json(analysis);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.post('/api/financial-advice', async (req, res) => {
  try {
    const analysis = await analyzeFinances(req.body);
    res.json(analysis);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);
});
