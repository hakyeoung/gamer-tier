import {randomBytes} from 'node:crypto';
// Browser ownership/retry token only. No visitor log or research analytics before consent.
export class OperationalIdentity {
 visit(token){return {token:/^[\w-]{43}$/.test(token??'')?token:randomBytes(32).toString('base64url'),visitor_id:null,visit_id:null};}
 begin(){return null;}
 repair(){} publish(){} viewed(){} feedback(){} cleanup(){return [];}
}
