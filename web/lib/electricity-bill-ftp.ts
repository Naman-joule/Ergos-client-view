// FTP access for electricity bills. Server only.
//
// Env (never NEXT_PUBLIC):
//   ELECTRICITY_BILL_FTP_URL   ftps://user:pass@host:21/  (preferred) or ftp://…  — an account for the bills folder only
//   ELECTRICITY_BILL_FTP_ROOT  folder the bills go under, default / (the account's own folder)
//   ELECTRICITY_BILL_FTP_CA    optional PEM of the server's certificate/CA, for FTPS with a self-signed certificate
import 'server-only';
import { ftpStore } from '@/lib/ftp-store';

export const billStore = ftpStore('ELECTRICITY_BILL_FTP', 'electricity bill');
