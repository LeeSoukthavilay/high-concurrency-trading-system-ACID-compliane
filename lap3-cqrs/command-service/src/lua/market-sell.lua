-- Atomic Market Sell: validate gold → deduct portfolio → add money → increase stock → record trade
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

local gold = tonumber(redis.call('HGET', portfolio_key, 'gold_grams') or '0')
if gold < gold_grams then
  return {err = 'INSUFFICIENT_GOLD'}
end

redis.call('HINCRBY', wallet_key, 'balance_baht', amount_baht)
redis.call('HINCRBYFLOAT', portfolio_key, 'gold_grams', -gold_grams)
redis.call('HINCRBY', asset_key, 'available', quantity)

redis.call('XADD', trade_stream, '*',
  'trade_id', trade_id,
  'buyer_id', 'MARKET',
  'seller_id', user_id,
  'quantity', quantity,
  'price_baht', price_baht,
  'amount_baht', amount_baht,
  'gold_grams', gold_grams,
  'type', 'MARKET',
  'ts', ts
)

local new_balance = tonumber(redis.call('HGET', wallet_key, 'balance_baht'))
local new_available = tonumber(redis.call('HGET', asset_key, 'available'))
return cjson.encode({ok = 'EXECUTED', balance = new_balance, available = new_available, trade_id = trade_id})
