-- Atomic Limit Order Match: cross bid/ask → match + transfer atomically
-- KEYS: buy_book, sell_book, wallet_buyer, wallet_seller, portfolio_buyer, portfolio_seller, asset, trades
-- ARGV: side, price_baht, quantity, user_id, trade_id, ts, gold_grams

local buy_book = KEYS[1]
local sell_book = KEYS[2]
local wallet_buyer = KEYS[3]
local wallet_seller = KEYS[4]
local portfolio_buyer = KEYS[5]
local portfolio_seller = KEYS[6]
local asset_key = KEYS[7]
local trade_stream = KEYS[8]

local side = ARGV[1]
local price_baht = tonumber(ARGV[2])
local quantity = tonumber(ARGV[3])
local user_id = ARGV[4]
local trade_id = ARGV[5]
local ts = ARGV[6]
local gold_grams = tonumber(ARGV[7])

if side == 'BUY' then
  local asks = redis.call('ZRANGE', sell_book, 0, 0, 'WITHSCORES')
  if #asks == 0 then
    redis.call('ZADD', buy_book, price_baht, trade_id .. ':' .. user_id .. ':' .. quantity .. ':' .. gold_grams)
    return cjson.encode({ok = 'OPEN', message = 'Order placed in book'}
  end

  local ask_id = asks[1]
  local ask_price = tonumber(asks[2])

  if price_baht >= ask_price then
    -- MATCH
    local seller_id = 'unknown'
    for part in string.gmatch(ask_id, '[^:]+') do
      if seller_id == 'unknown' then seller_id = part end
    end
    -- Parse: order_ref = trade_id:user_id:quantity:gold_grams
    local parts = {}
    for part in string.gmatch(ask_id, '[^:]+') do
      table.insert(parts, part)
    end
    seller_id = parts[2]

    local amount_baht = ask_price * quantity
    redis.call('ZREM', sell_book, ask_id)
    redis.call('HINCRBY', wallet_buyer, 'balance_baht', -amount_baht)
    redis.call('HINCRBY', wallet_seller, 'balance_baht', amount_baht)
    redis.call('HINCRBYFLOAT', portfolio_buyer, 'gold_grams', gold_grams)
    redis.call('HINCRBYFLOAT', portfolio_seller, 'gold_grams', -gold_grams)

    redis.call('XADD', trade_stream, '*',
      'trade_id', trade_id, 'buyer_id', user_id, 'seller_id', seller_id,
      'quantity', quantity, 'price_baht', ask_price, 'type', 'LIMIT_MATCH', 'ts', ts
    )
    return cjson.encode({ok = 'MATCHED', price = ask_price, seller = seller_id, trade_id = trade_id}
  else
    redis.call('ZADD', buy_book, price_baht, trade_id .. ':' .. user_id .. ':' .. quantity .. ':' .. gold_grams)
    return cjson.encode({ok = 'OPEN', message = 'Order placed in book'}
  end
else
  -- SELL
  local bids = redis.call('ZREVRANGE', buy_book, 0, 0, 'WITHSCORES')
  if #bids == 0 then
    redis.call('ZADD', sell_book, price_baht, trade_id .. ':' .. user_id .. ':' .. quantity .. ':' .. gold_grams)
    return cjson.encode({ok = 'OPEN', message = 'Order placed in book'}
  end

  local bid_id = bids[1]
  local bid_price = tonumber(bids[2])

  if price_baht <= bid_price then
    local parts = {}
    for part in string.gmatch(bid_id, '[^:]+') do
      table.insert(parts, part)
    end
    local buyer_id = parts[2]
    local amount_baht = bid_price * quantity

    redis.call('ZREM', buy_book, bid_id)
    redis.call('HINCRBY', wallet_buyer, 'balance_baht', -amount_baht)
    redis.call('HINCRBY', wallet_seller, 'balance_baht', amount_baht)
    redis.call('HINCRBYFLOAT', portfolio_buyer, 'gold_grams', gold_grams)
    redis.call('HINCRBYFLOAT', portfolio_seller, 'gold_grams', -gold_grams)

    redis.call('XADD', trade_stream, '*',
      'trade_id', trade_id, 'buyer_id', buyer_id, 'seller_id', user_id,
      'quantity', quantity, 'price_baht', bid_price, 'type', 'LIMIT_MATCH', 'ts', ts
    )
    return cjson.encode({ok = 'MATCHED', price = bid_price, buyer = buyer_id, trade_id = trade_id}
  else
    redis.call('ZADD', sell_book, price_baht, trade_id .. ':' .. user_id .. ':' .. quantity .. ':' .. gold_grams)
    return cjson.encode({ok = 'OPEN', message = 'Order placed in book'}
  end
end
