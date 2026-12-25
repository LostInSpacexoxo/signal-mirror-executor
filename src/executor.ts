import {check,fresh,InputError,limits,parseSignal,parseTargets,planOrder,type Exchange,type Limits,type Market,type Order,type Target} from './model.js';
import {digest,Ledger,lockJournal} from './journal.js';
import {credentials,feeNotice,venue} from './venues/index.js';
import type {Venue} from './venues/shared.js';

export interface Settings {
  targets:string; caps?:Partial<Limits>; journal?:string; live?:boolean; confirmLive?:boolean;
}
export interface Outcome {key:string; status:'planned'|'simulated'|'placed'|'skipped'|'failed'|'cancelled'|'would-cancel'; order?:Order; id?:string; reason?:string}
export function consent(live=false,confirm=false) {
  check(typeof live==='boolean' && typeof confirm==='boolean' && live===confirm,'Live execution requires --live and --confirm-live together');
  return live;
}
export const defaultJournal='signal-mirror.journal.jsonl';
export function safeMessage(e:unknown) {return e instanceof InputError?e.message:'Operation failed';}
export class Session {
  private queue:Promise<unknown>=Promise.resolve();
  private closed=false;
  private readonly clients=new Map<string,Venue>();
  private readonly mode:'dry'|'live';
  private readonly cap:Limits;
  readonly notice?:string;
  private readonly targets:Target[];
  private readonly ledger:Ledger;
  private readonly release?:()=>void;

  constructor(settings:Settings, private readonly purpose:'plan'|'run'|'cancel', private readonly factory=venue) {
    this.mode=consent(settings.live,settings.confirmLive)?'live':'dry';
    check(purpose!=='plan' || this.mode==='dry','Plan is dry-run only');
    this.targets=purpose==='cancel'?[]:parseTargets(settings.targets);
    this.cap=limits(settings.caps);
    if(this.mode==='live') for(const t of this.targets) credentials(t.exchange,t.market);
    if(purpose==='plan') this.ledger=new Ledger();
    else {
      const journal=lockJournal(settings.journal??defaultJournal,purpose!=='cancel');
      this.ledger=journal.ledger;this.release=journal.close;
    }
    if(this.mode==='live' && (this.targets.some(t=>t.exchange==='hyperliquid') ||
      (purpose==='cancel' && [...this.ledger.positions.values()].some(p=>p.state==='placed' && p.order.exchange==='hyperliquid')))) this.notice=feeNotice;
  }
  private client(exchange:Exchange,market:Market,signed=false) {
    const k=[exchange,market,signed].join(':');
    if(!this.clients.has(k)) this.clients.set(k,this.factory(exchange,market,signed));
    return this.clients.get(k)!;
  }
  private serial<T>(work:()=>Promise<T>):Promise<T> {
    check(!this.closed,'Session closed');
    const result=this.queue.then(work);
    this.queue=result.catch(()=>{});return result;
  }
  execute(input:unknown,requestKey?:string):Promise<Outcome[]> {
    check(this.purpose!=='cancel','Cannot place through cancellation session');
    const signal=parseSignal(input);
    return this.serial(async()=>{
      if(requestKey!==undefined) {
        check(/^[A-Za-z0-9._-]{1,128}$/.test(requestKey),'Invalid idempotency key');
        const key=digest(requestKey);
        const fingerprint=digest(JSON.stringify([signal.signalId,signal.timestamp,signal.symbol,signal.side,signal.quantity,signal.price,signal.type]));
        const known=this.ledger.requests.get(this.mode+':'+key);
        check(!known || known===fingerprint,'Idempotency key conflict');
        if(!known) this.ledger.record({kind:'request',mode:this.mode,key,fingerprint});
      }
      const results:Outcome[]=[];
      for(const t of this.targets) {
        const key=[signal.signalId,t.exchange,t.market].join(':'), mode=this.mode;
        const prior=this.ledger.positions.get(mode+':'+key);
        if(prior) {
          this.ledger.record({kind:'skipped',mode,key});
          results.push({key,status:prior.state==='intent'?'failed':'skipped',reason:prior.state==='intent'?'Unresolved submission':'Already processed'});continue;
        }
        let order:Order;
        try {
          fresh(signal,this.cap);
          const [base,quote]=signal.symbol.split('/');
          const data=await this.client(t.exchange,t.market).snapshot(base,quote);
          order=planOrder(signal,t,data,this.cap,this.ledger.usage(mode));
        } catch(e) {
          this.ledger.record({kind:'failed',mode,key});
          results.push({key,status:'failed',reason:safeMessage(e)});continue;
        }
        if(mode==='dry') {
          this.ledger.record({kind:'simulated',key,mode,order});
          results.push({key,status:this.purpose==='plan'?'planned':'simulated',order});continue;
        }
        const signed=this.client(t.exchange,t.market,true);
        this.ledger.record({kind:'intent',key,mode,order});
        let id:string;
        try {fresh(signal,this.cap);id=await signed.place(order);}
        catch {
          this.ledger.record({kind:'failed',key,mode});
          results.push({key,status:'failed',reason:'Unresolved submission. Reconcile with exchange.'});continue;
        }
        this.ledger.record({kind:'placed',key,mode,id});
        results.push({key,status:'placed',id,order});
      }
      return results;
    });
  }
  cancel():Promise<Outcome[]> {
    check(this.purpose==='cancel','Requires cancellation session');
    return this.serial(async()=>{
      const results:Outcome[]=[];
      const open=[...this.ledger.positions].filter(([key,p])=>key.startsWith('live:') && p.state==='placed');
      if(this.mode==='live') for(const [,p] of open) credentials(p.order.exchange,p.order.market);
      for(const [full,p] of open) {
        const key=full.slice(5),id=p.id!;
        if(this.mode==='dry') {results.push({key,id,status:'would-cancel'});continue;}
        try {await this.client(p.order.exchange,p.order.market,true).cancel(p.order,id);}
        catch {
          this.ledger.record({kind:'failed',mode:'live',key});
          results.push({key,id,status:'failed',reason:'Cancellation unconfirmed'});continue;
        }
        this.ledger.record({kind:'cancelled',mode:'live',key,id});results.push({key,id,status:'cancelled'});
      }
      return results;
    });
  }
  async close() {
    if(this.closed) return;
    this.closed=true;
    await this.queue;this.release?.();
  }
}
export function createSession(settings:Settings,purpose:'plan'|'run'|'cancel'='run') {
  return new Session(settings,purpose);
}
