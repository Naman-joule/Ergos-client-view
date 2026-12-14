// FTP access for IEX obligation reports. Server only.
//
// Env (never NEXT_PUBLIC):
//   OBLIGATION_FTP_URL   ftps://user:pass@host:21/  (preferred) or ftp://…
//                        An account that can read and write ONLY the obligation folder; it is separate from
//                        REPORTS_FTP_URL, which stays read-only.
//   OBLIGATION_FTP_ROOT  folder the reports go under, default /iex_obligation
//   OBLIGATION_FTP_CA    optional PEM of the server's certificate/CA, for FTPS with a self-signed certificate
import 'server-only';
import { ftpStore } from '@/lib/ftp-store';

const store = ftpStore('OBLIGATION_FTP', 'obligation');

export const obligationFtpConfigured = store.configured;
export const putObligationFile = store.put;
export const getObligationFile = store.get;
