import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseSignal, parseTargets, planOrder, limits } from '../dist/index.js';

const now = Date.now();
const signal = {signalId:'s1', timestamp:now, symbol:'BTC/USDT', side:'buy', price:'10', quantity:'2'};
const market = {instrument:'BTCUSDT', last:'10', tick:'0.05', lot:'0.3', unit:'1', minSize:'0.1', minNotional:'1', asks:[['10.011','100']], bids:[['10','100']]};
function plan(scale, overrides={}, book=market, source=signal, usage={total:'0', open:0}) {
  return planOrder(parseSignal(source), parseTargets('binance:spot:'+scale)[0], book, limits(overrides), usage, now);
}
test('integer multiples of tick and lot across sizing modes', () => {
  for (const scale of ['fixed=20','qty=1','notional=1','percent=20']) {
    const order = plan(scale);
    assert.equal(order.price,'10.05');
    assert.equal(order.size,'1.8');
    assert.equal(order.notional,'18.09');
  }
});
test('depth, slippage, minimums, age, open and total caps fail closed', () => {
  for (const args of [
    ['qty=100'], ['qty=1',{maxSlippageBps:'1'}], ['qty=1',{}, {...market, asks:[['10','0.1']]}],
    ['fixed=0.1'], ['qty=1',{},market,{...signal,timestamp:now-60001}],
    ['qty=1',{},market,signal,{open:10,total:'0'}], ['qty=1',{},market,signal,{open:0,total:'499'}]
  ]) assert.throws(()=>plan(...args));
  for (const cap of [{maxNotionalUsd:'10001'}, {maxTotalNotionalUsd:'50001'}, {maxOpenOrders:51},{maxSlippageBps:'501'}]) assert.throws(()=>limits(cap));
});
test('reject unknown keys and malformed normalized signals', () => {
  for(const partial of [{extra:1},{quantity:2},{quantity:'Infinity'},{timestamp:null},{symbol:'BTC/EUR'},{signalId:'a:b'},{side:'SELL'}])
    assert.throws(()=>parseSignal({...signal,...partial}));
});
