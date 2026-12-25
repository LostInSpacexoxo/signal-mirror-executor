import {RestClientV5} from 'bybit-api';
import {type Market} from '../model.js';
import {listed, confirmed, orderId, snapshot, type Options, type Venue} from './shared.js';
export function bybit(category:Market, opts:Options):Venue {
  const c=new RestClientV5({key:opts.apiKey,secret:opts.apiSecret,baseUrl:opts.baseUrl});
  return {
    async snapshot(base,quote) {
      const symbol=base+quote;
      const [info,depth,ticker]=await Promise.all([c.getInstrumentsInfo({category,symbol}),c.getOrderbook({category,symbol}),category==='spot'?c.getTickers({category,symbol}):c.getTickers({category,symbol})]);
      confirmed([info,depth,ticker].every(r=>r.retCode===0));
      const row=listed(info.result.list.find(r=>r.symbol===symbol && r.status==='Trading' && (!('contractType' in r) || r.contractType==='LinearPerpetual')));
      const lot=row.lotSizeFilter;
      return snapshot(symbol,listed(ticker.result.list.find(r=>r.symbol===symbol)).lastPrice,{asks:depth.result.a,bids:depth.result.b},row.priceFilter.tickSize,'qtyStep' in lot?lot.qtyStep:lot.basePrecision,lot.minOrderQty,'minOrderAmt' in lot?lot.minOrderAmt:lot.minNotionalValue);
    },
    async place(o) {
      const r=await c.submitOrder({category,symbol:o.instrument,side:o.side==='buy'?'Buy':'Sell',orderType:'Limit',qty:o.size,price:o.price,timeInForce:'GTC'});
      confirmed(r.retCode===0); return orderId(r.result.orderId);
    },
    async cancel(o,id) {const r=await c.cancelOrder({category,symbol:o.instrument,orderId:id});confirmed(r.retCode===0 && r.result.orderId===id);}
  };
}
