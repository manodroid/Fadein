// ecosystem.config.js
// PM2 process management configuration
// Start with: pm2 start ecosystem.config.js
// Monitor: pm2 monit
// Logs: pm2 logs

module.exports = {
  apps: [
    {
      name: 'barber-app',
      script: './server.js',
      instances: 1,
      exec_mode: 'fork',
      watch: false,
      max_memory_restart: '500M',
      env: {
        NODE_ENV: 'production',
        PORT: 3000,
        TZ: 'Europe/Tirane'
      },
      error_file: './logs/error.log',
      out_file: './logs/out.log',
      log_date_format: 'YYYY-MM-DD HH:mm:ss Z',
      merge_logs: true,
      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s'
    }
  ],
  deploy: {
    production: {
      user: 'node',
      host: '127.0.0.1',
      ref: 'origin/main',
      repo: 'git@github.com:yourname/barber-app.git',
      path: '/var/www/barber-app',
      'post-deploy': 'npm install && pm2 reload ecosystem.config.js --env production'
    }
  }
};
