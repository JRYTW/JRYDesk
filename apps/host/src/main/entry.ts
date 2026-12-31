// The system service starts the same program before anyone has signed in.
if (process.argv.includes('--prelogin')) void import('./prelogin.ts');
else void import('./main.ts');
