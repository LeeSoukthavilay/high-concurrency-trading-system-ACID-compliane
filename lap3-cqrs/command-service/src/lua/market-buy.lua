-- Atomic Market Buy: validate balance → deduct money → add gold → reduce stock → record trade
-- KEYS[1]=wallet:{user}, KEYS[2]=asset:{id}, KEYS[3]=portfolio:{user}:{id}, KEYS[4]=trades:{id}
-- ARGV[1]=trade_id, ARGV[2]=amount_baht, ARGV[3]=gold_grams, ARGV[4]=quantity, ARGV[5]=price_baht
-- ARGV[6]=user_id, ARGV[7]=asset_id, ARGV[8]=timestamp

local wallet_key = KEYS[1]
local asset_key = KEYS[2]
local portfolio_key = KEYS[3]
local trade_stream = KEYS[4]

local trade_id = ARGV[1]
local amount_baht = tonumber(ARGV[2])
local gold_grams = tonumber(ARGV[3])
local quantity = tonumber(ARGV[4])
local price_baht = tonumber(ARGV[5])
local user_id = ARGV[6]
local asset_id = ARGV[7]
local ts = ARGV[8]

local balance = tonumber(redis.call('HGET', wallet_key, 'balance_baht') or '0')
if balance < amount_baht then
  return {err = 'INSUFFICIENT_BALANCE'}
end

local available = tonumber(redis.call('HGET', asset_key, 'available') or '0')
if available < quantity then
  return {err = 'INSUFFICIENT_STOCK'}
end

redis.call('HINCRBY', wallet_key, 'balance_baht', -amount_baht)
redis.call('HINCRBYFLOAT', portfolio_key, 'gold_grams', gold_grams)
redis.call('HINCRBY', asset_key, 'available', -quantity)

redis.call('XADD', trade_stream, '*',
  'trade_id', trade_id,
  'buyer_id', user_id,
  'seller_id', 'MARKET',
  'quantity', quantity,
  'price_baht', price_baht,
  'amount_baht', amount_baht,
  'gold_grams', gold_grams,
  'type', 'MARKET',
  'ts', ts
)

local new_balance = balance - amount_baht
local new_available = available - quantity
return cjson.encode({ok = 'EXECUTED', balance = new_balance, available = new_available, trade_id = trade_id})
