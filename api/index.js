/**
 * Vercel Serverless Entrypoint for the Express API.
 */
const { createApp } = require('../src/app');

const app = createApp();

module.exports = app;
