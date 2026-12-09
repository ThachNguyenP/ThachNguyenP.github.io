---
layout: post
title:  "346. Blockchain từ khái niệm tới thực hành (Bài 6: Giao dịch, số dư và mempool)."
date:   2026-12-06 14:05:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ruby]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Block đã có, Proof of Work đã có, nhưng giao dịch vẫn là chuỗi chữ "An gửi Bình 10" mà ai cũng viết được. Bài này biến blockchain mini thành một hệ thống tiền tệ thật sự: giao dịch có chữ ký, số dư được tính từ lịch sử, có phí, có hàng đợi giao dịch, và không ai tiêu được tiền không phải của mình hay tiêu một đồng hai lần.

Cuối bài, thư mục `minichain` có đủ 5 file: `merkle.rb`, `wallet.rb`, `transaction.rb`, `block.rb`, `blockchain.rb`.

#### Hai cách ghi số dư

Trước khi viết code, phải chọn cách sổ cái ghi nhận "ai có bao nhiêu". Có hai mô hình:

**UTXO** (Unspent Transaction Output), mô hình của Bitcoin. Không có khái niệm "số dư". Thay vào đó là các "tờ tiền": mỗi giao dịch **tiêu** một số tờ tiền cũ (input) và **tạo** ra các tờ tiền mới (output). Bạn có tờ 7 và tờ 5, muốn trả 10: giao dịch tiêu cả hai tờ, tạo một tờ 10 cho người nhận và một tờ 2 **trả lại cho chính bạn** (tiền thối). Số dư của bạn là tổng các tờ chưa tiêu mang tên bạn, ví phải tự cộng.

**Tài khoản** (account), mô hình của Ethereum. Sổ cái giữ một bảng `địa chỉ → số dư`, giống ngân hàng. Giao dịch trừ bên gửi, cộng bên nhận.

![So sánh UTXO và mô hình tài khoản khi An trả Bình 10]({{ site.baseurl }}/assets/images/post_346/utxo-va-tai-khoan.svg)

| | UTXO | Tài khoản |
|---|---|---|
| Chống tiêu hai lần | Tờ tiền đã tiêu thì không tiêu lại được | Cần thêm `nonce` cho mỗi tài khoản |
| Xử lý song song | Dễ: giao dịch tiêu tờ khác nhau không đụng nhau | Khó hơn: cùng tài khoản phải theo thứ tự |
| Riêng tư | Tốt hơn chút: mỗi lần thối tiền có thể về địa chỉ mới | Một địa chỉ dùng mãi, dễ theo dõi |
| Smart contract | Phức tạp | Tự nhiên: contract là một tài khoản có code và dữ liệu |
| Dễ hiểu | Khó lúc đầu | Như ngân hàng |

Blockchain mini chọn **mô hình tài khoản**, vì dễ hiểu và vì từ bài 9 ta làm việc với Ethereum.

#### Giao dịch và nonce

Một giao dịch gồm: người gửi (`from`), người nhận (`to`), số tiền (`amount`), phí (`fee`), **`nonce`**, khóa công khai và chữ ký của người gửi.

`nonce` ở đây khác `nonce` trong block (bài 5). Đây là **số thứ tự giao dịch** của mỗi tài khoản: giao dịch đầu tiên của An có nonce 0, giao dịch thứ hai nonce 1, và cứ thế. Sổ cái nhớ nonce kế tiếp của từng địa chỉ. Nhờ vậy:

- **Chống phát lại** (replay): Bình nhận được giao dịch "An gửi Bình 30, nonce 0" có chữ ký hợp lệ. Nếu không có nonce, Bình gửi lại y nguyên giao dịch đó lên mạng 10 lần và nhận 300. Có nonce, lần gửi thứ hai bị từ chối vì nonce của An đã là 1.
- **Thứ tự rõ ràng**: An gửi hai giao dịch liền nhau, chúng phải được thực hiện theo đúng thứ tự nonce.

Ethereum làm đúng như vậy. Nếu bạn từng thấy giao dịch trong MetaMask bị "kẹt" và các giao dịch sau cũng không chạy, thường là do một nonce nhỏ hơn đang chờ.

File `transaction.rb`:

```ruby
require "json"
require "digest"
require_relative "wallet"

class Transaction
  COINBASE = "COINBASE"

  attr_reader :from, :to, :amount, :fee, :nonce, :public_key, :signature

  def initialize(from:, to:, amount:, nonce:, fee: 0, public_key: nil, signature: nil)
    @from, @to, @amount, @fee, @nonce = from, to, amount, fee, nonce
    @public_key, @signature = public_key, signature
  end

  # Giao dịch thưởng cho thợ đào, không có người gửi
  def self.coinbase(to:, amount:, height:)
    new(from: COINBASE, to: to, amount: amount, nonce: height)
  end

  def coinbase? = from == COINBASE

  # Phần được ký: mọi thứ trừ chữ ký
  def payload = JSON.generate({ from:, to:, amount:, fee:, nonce: })

  def id = Digest::SHA256.hexdigest(JSON.generate(to_h))

  def sign(wallet)
    raise ArgumentError, "ví không khớp người gửi" unless wallet.address == from

    @public_key = wallet.public_key_hex
    @signature = wallet.sign(payload)
    self
  end

  def valid_signature?
    return true if coinbase?
    return false unless public_key && signature
    return false unless Wallet.address_of(public_key) == from

    Wallet.verify(public_key, payload, signature)
  end

  def to_h = { from:, to:, amount:, fee:, nonce:, public_key:, signature: }

  def self.from_h(h)
    h = h.transform_keys(&:to_sym)
    new(**h.slice(:from, :to, :amount, :fee, :nonce, :public_key, :signature))
  end
end
```

Ba điểm quan trọng nhất:

- **`payload`** là phần được ký: mọi trường **trừ** chữ ký (không thể ký lên chính chữ ký). Nếu ai sửa `amount` hay `to` sau khi ký, chữ ký không còn khớp.
- **`valid_signature?`** kiểm tra hai điều. Một, chữ ký đúng với khóa công khai đi kèm. Hai, khóa công khai đó **băm ra đúng địa chỉ `from`**. Thiếu điều thứ hai, Bình có thể ghi `from` là địa chỉ của An rồi ký bằng khóa của chính Bình, và chữ ký vẫn "hợp lệ". Đây là loại lỗi rất dễ bỏ sót.
- **Coinbase** là giao dịch tạo tiền mới cho thợ đào, không có người gửi nên không có chữ ký. `nonce` của nó là chiều cao block, để hai coinbase ở hai block khác nhau không bao giờ trùng ID.

Số tiền là **số nguyên**. Không bao giờ dùng số thực cho tiền: `0.1 + 0.2` trong máy tính là `0.30000000000000004`. Bitcoin đếm bằng satoshi (1 BTC = 100 triệu satoshi), Ethereum đếm bằng wei (1 ETH = 10^18 wei).

#### Block chứa giao dịch thật

Viết `block.rb` hoàn chỉnh. So với `block_v2.rb` của bài 5, gốc Merkle giờ tính từ ID giao dịch, `mine!` có thể dừng giữa chừng, và có thêm `to_h`/`from_h` để gửi block qua mạng ở bài 7:

```ruby
require "digest"
require_relative "merkle"
require_relative "transaction"

class Block
  attr_reader :height, :prev_hash, :timestamp, :transactions, :merkle_root,
              :difficulty, :nonce, :hash

  def initialize(height:, prev_hash:, transactions:, difficulty:,
                 timestamp: Time.now.to_i, nonce: 0)
    @height, @prev_hash, @timestamp = height, prev_hash, timestamp
    @transactions, @difficulty, @nonce = transactions, difficulty, nonce
    @merkle_root = Merkle.root(transactions.map(&:id))
    @hash = compute_hash
  end

  def header = [height, prev_hash, timestamp, merkle_root, difficulty, nonce].join("|")
  def compute_hash = Digest::SHA256.hexdigest(header)

  # Hash phải bắt đầu bằng `difficulty` chữ số 0 (hệ hex)
  def meets_target? = hash.start_with?("0" * difficulty)

  # Mỗi chữ số 0 thêm vào khó gấp 16 lần
  def work = 16**difficulty

  # Thử nonce cho tới khi đạt mục tiêu. `stop` cho phép dừng giữa chừng.
  def mine!(stop: -> { false })
    until meets_target?
      @nonce += 1
      @hash = compute_hash
      return false if (@nonce % 10_000).zero? && stop.call
    end
    true
  end

  def to_h
    { height:, prev_hash:, timestamp:, difficulty:, nonce:, hash:, merkle_root:,
      transactions: transactions.map(&:to_h) }
  end

  def self.from_h(h)
    h = h.transform_keys(&:to_sym)
    block = new(height: h[:height], prev_hash: h[:prev_hash], timestamp: h[:timestamp],
                difficulty: h[:difficulty], nonce: h[:nonce],
                transactions: h[:transactions].map { Transaction.from_h(_1) })
    raise ArgumentError, "hash không khớp nội dung" unless block.hash == h[:hash]

    block
  end
end
```

`from_h` tự tính lại hash từ dữ liệu nhận được và so với hash được gửi kèm. Dữ liệu đến từ mạng thì không bao giờ tin, luôn tính lại.

#### Trạng thái: số dư được tính ra từ lịch sử

Điểm mấu chốt của blockchain mô hình tài khoản: **số dư không được lưu trong block**. Block chỉ chứa giao dịch. Số dư là kết quả của việc **chạy lại mọi giao dịch từ genesis tới giờ**. Kết quả đó gọi là **trạng thái** (state).

Hai node có cùng chuỗi block, chạy cùng luật, chắc chắn ra cùng trạng thái. Đây là lý do mọi luật phải **tất định**: không đọc giờ hệ thống, không gọi số ngẫu nhiên, không phụ thuộc thứ tự duyệt Hash. Một node có kết quả khác là node đó bị tách khỏi mạng.

Trạng thái của blockchain mini gồm hai bảng: số dư và nonce kế tiếp của mỗi địa chỉ.

#### Lớp Blockchain hoàn chỉnh

File `blockchain.rb` dài nhất, ta đi từng phần. Phần đầu khai báo hằng số, trạng thái và độ khó (đã giải thích ở bài 5):

```ruby
require_relative "block"

class Blockchain
  class InvalidBlock < StandardError; end
  class InvalidTransaction < StandardError; end

  REWARD = 50                # thưởng cho mỗi block
  BLOCK_TIME = 5             # muốn mỗi block mất ~5 giây
  ADJUST_EVERY = 10          # xem lại độ khó sau mỗi 10 block
  GENESIS = Block.new(height: 0, prev_hash: "0" * 64, transactions: [],
                      difficulty: 0, timestamp: 1_767_225_600)

  # Trạng thái: số dư và nonce kế tiếp của từng địa chỉ
  State = Struct.new(:balances, :nonces) do
    def self.empty = new(Hash.new(0), Hash.new(0))
    def dup = State.new(balances.dup, nonces.dup)
  end

  attr_reader :blocks, :mempool, :state

  def initialize(initial_difficulty: 4)
    @initial_difficulty = initial_difficulty
    @blocks = [GENESIS]
    @state = State.empty
    @mempool = []
  end

  def tip = blocks.last
  def height = tip.height
  def balance(address) = state.balances[address]
  def total_work(chain = blocks) = chain.sum(&:work)

  # ---------- độ khó ----------
  def difficulty_after(chain)
    last = chain.last
    return @initial_difficulty if last.height.zero?
    return last.difficulty unless (last.height % ADJUST_EVERY).zero?

    first = chain[last.height - ADJUST_EVERY + 1]
    actual = last.timestamp - first.timestamp      # thời gian của 9 khoảng giữa 10 block
    expected = (ADJUST_EVERY - 1) * BLOCK_TIME
    if actual < expected / 2 then last.difficulty + 1
    elsif actual > expected * 2 then [last.difficulty - 1, 1].max
    else last.difficulty
    end
  end
```

`Hash.new(0)` trả về 0 cho địa chỉ chưa từng xuất hiện, nên không cần kiểm tra `nil`. `State#dup` copy cả hai bảng, vì ta sẽ thường xuyên "thử áp dụng" giao dịch lên một bản nháp mà không đụng trạng thái thật.

**Kiểm tra và áp dụng giao dịch**, hai hàm nhỏ nhưng là trái tim của sổ cái:

```ruby
  # ---------- giao dịch ----------
  def check_transaction!(state, tx)
    raise InvalidTransaction, "chữ ký sai" unless tx.valid_signature?
    raise InvalidTransaction, "số tiền phải dương" unless tx.amount.is_a?(Integer) && tx.amount.positive?
    raise InvalidTransaction, "phí không hợp lệ" unless tx.fee.is_a?(Integer) && tx.fee >= 0
    raise InvalidTransaction, "sai nonce" unless tx.nonce == state.nonces[tx.from]
    raise InvalidTransaction, "không đủ số dư" if state.balances[tx.from] < tx.amount + tx.fee
  end

  def apply_transaction(state, tx)
    state.balances[tx.from] -= tx.amount + tx.fee
    state.balances[tx.to] += tx.amount
    state.nonces[tx.from] += 1
  end
```

Thử nghĩ xem mỗi dòng `raise` chặn kiểu tấn công nào. Dòng "số tiền phải dương" trông thừa, nhưng thiếu nó thì An gửi Bình **âm** 100 sẽ trừ âm của An (tức cộng 100) và cộng âm cho Bình (tức lấy đi 100 của Bình). Kiểm tra kiểu `Integer` chặn số thực và chuỗi gửi từ mạng.

Phí bị trừ khỏi người gửi nhưng **không cộng cho ai** trong `apply_transaction`. Nó sẽ được cộng cho thợ đào qua giao dịch coinbase.

**Mempool** là hàng đợi các giao dịch đã hợp lệ nhưng chưa vào block:

```ruby
  # Nhận giao dịch vào mempool nếu hợp lệ với trạng thái hiện tại + các giao dịch đang chờ
  def add_transaction(tx)
    raise InvalidTransaction, "giao dịch coinbase không được gửi tay" if tx.coinbase?
    raise InvalidTransaction, "đã có trong mempool" if mempool.any? { _1.id == tx.id }

    pending = state.dup
    mempool.each { apply_transaction(pending, _1) }
    check_transaction!(pending, tx)
    mempool << tx
    tx
  end
```

Giao dịch mới được kiểm tra trên trạng thái **sau khi** đã áp dụng các giao dịch đang chờ. Nếu An có 100 và đã có giao dịch chờ gửi 80, giao dịch thứ hai gửi 50 sẽ bị từ chối ngay ở mempool, dù trạng thái chính thức vẫn ghi An có 100. Đây là lớp chống tiêu hai lần đầu tiên.

**Tạo block ứng viên**, việc của thợ đào:

```ruby
  # ---------- block ----------
  # Tạo block ứng viên: coinbase + các giao dịch hợp lệ, ưu tiên phí cao
  def candidate_block(miner_address)
    pending = state.dup
    chosen = []
    waiting = mempool.sort_by { -_1.fee }
    loop do
      ready = waiting.select do |tx|
        check_transaction!(pending, tx)
        apply_transaction(pending, tx)
        true
      rescue InvalidTransaction
        false # chưa tới lượt (nonce) hoặc thiếu tiền, thử lại vòng sau
      end
      break if ready.empty?

      chosen.concat(ready)
      waiting -= ready
    end
    fees = chosen.sum(&:fee)
    coinbase = Transaction.coinbase(to: miner_address, amount: REWARD + fees, height: height + 1)
    Block.new(height: height + 1, prev_hash: tip.hash, transactions: [coinbase, *chosen],
              difficulty: difficulty_after(blocks), timestamp: [Time.now.to_i, tip.timestamp].max)
  end

  def mine_block(miner_address)
    block = candidate_block(miner_address)
    block.mine!
    add_block(block)
  end
```

Thợ đào sắp giao dịch theo phí giảm dần, vì phí vào túi họ. Vòng `loop` xử lý một tình huống tinh tế: An gửi giao dịch nonce 0 phí 1, rồi nonce 1 phí 5. Sắp theo phí, nonce 1 đứng trước và bị từ chối vì "sai nonce". Vòng sau, nonce 0 đã được chọn, nonce 1 hợp lệ. Lặp tới khi không chọn thêm được giao dịch nào.

Đây cũng là "thị trường phí" của blockchain thật: block có giới hạn, mạng đông thì ai trả phí cao được vào trước. Trên Bitcoin, phí tính theo kích thước giao dịch (satoshi mỗi byte). Ethereum có cơ chế gas riêng (bài 9).

**Kiểm tra block**, phần mọi node làm khi nhận block từ người khác:

```ruby
  # Kiểm tra block nối vào cuối `chain` và trả về trạng thái mới
  def apply_block(chain, state, block)
    prev = chain.last
    raise InvalidBlock, "sai chiều cao" unless block.height == prev.height + 1
    raise InvalidBlock, "prev_hash không khớp" unless block.prev_hash == prev.hash
    raise InvalidBlock, "hash không khớp nội dung" unless block.hash == block.compute_hash
    raise InvalidBlock, "sai độ khó" unless block.difficulty == difficulty_after(chain)
    raise InvalidBlock, "chưa đủ proof of work" unless block.meets_target?
    raise InvalidBlock, "thời gian lùi về quá khứ" if block.timestamp < prev.timestamp
    raise InvalidBlock, "thời gian ở tương lai" if block.timestamp > Time.now.to_i + 60

    coinbase, *txs = block.transactions
    raise InvalidBlock, "thiếu coinbase" unless coinbase&.coinbase?

    new_state = state.dup
    txs.each do |tx|
      raise InvalidBlock, "chỉ được một coinbase" if tx.coinbase?

      check_transaction!(new_state, tx)
      apply_transaction(new_state, tx)
    end
    raise InvalidBlock, "thưởng quá mức" if coinbase.amount > REWARD + txs.sum(&:fee)

    new_state.balances[coinbase.to] += coinbase.amount
    new_state
  rescue InvalidTransaction => e
    raise InvalidBlock, "giao dịch sai: #{e.message}"
  end

  def add_block(block)
    @state = apply_block(blocks, state, block)
    blocks << block
    ids = block.transactions.map(&:id)
    mempool.reject! { ids.include?(_1.id) }
    revalidate_mempool
    block
  end
```

`apply_block` không sửa gì cả: nó nhận trạng thái cũ, trả về trạng thái mới, hoặc ném lỗi. Chỉ khi mọi thứ đều đúng, `add_block` mới gán trạng thái mới và nối block. Một block có 1.000 giao dịch đúng và 1 giao dịch sai thì **cả block bị từ chối**, không có chuyện nhận một phần.

Luật "thưởng quá mức" đảm bảo thợ đào không tự in thêm tiền. Đây chính là luật giới hạn tổng cung của Bitcoin: thợ đào nào tự thưởng 51 BTC thay vì 50, block của họ bị cả mạng bỏ qua, công đào thành công cốc.

**Kiểm tra cả chuỗi và đổi chuỗi**, phần dùng ở bài 7 khi các node bất đồng:

```ruby
  # Kiểm tra lại toàn bộ chuỗi từ genesis, trả về trạng thái cuối
  def replay(chain)
    raise InvalidBlock, "genesis khác" unless chain.first.hash == GENESIS.hash

    chain.drop(1).each_with_index.reduce(State.empty) do |st, (block, i)|
      apply_block(chain[0..i], st, block)
    end
  end

  def valid?(chain = blocks)
    replay(chain)
    true
  rescue InvalidBlock
    false
  end

  # Quy tắc chuỗi nặng nhất: nhận chuỗi khác nếu nó có tổng công lớn hơn
  def replace_chain(chain)
    return false unless total_work(chain) > total_work

    new_state = replay(chain)

    kept = chain.map(&:hash)
    dropped = blocks.reject { kept.include?(_1.hash) }
    @blocks = chain
    @state = new_state
    # giao dịch trong các block bị bỏ quay lại mempool
    in_chain = chain.flat_map { |b| b.transactions.map(&:id) }
    @mempool = (dropped.flat_map(&:transactions).reject(&:coinbase?) + mempool)
                 .uniq(&:id).reject { in_chain.include?(_1.id) }
    revalidate_mempool
    true
  rescue InvalidBlock
    false
  end

  private

  def revalidate_mempool
    pending = state.dup
    @mempool = mempool.sort_by(&:nonce).select do |tx|
      check_transaction!(pending, tx)
      apply_transaction(pending, tx)
      true
    rescue InvalidTransaction
      false
    end
  end
end
```

`replay` là định nghĩa chính xác của "trạng thái được tính ra từ lịch sử": bắt đầu từ trạng thái rỗng, áp dụng lần lượt từng block. Node Ethereum mới tham gia mạng cũng có thể làm đúng như thế (gọi là full sync), chỉ là mất nhiều ngày với hàng chục triệu block.

`replace_chain` sẽ được giải thích kỹ ở bài 7. `revalidate_mempool` dọn mempool sau mỗi thay đổi: giao dịch nào giờ không còn hợp lệ (ví dụ nonce đã bị dùng bởi một giao dịch khác trong block mới) thì bỏ.

#### Chạy thử

File `demo_tx.rb`:

```ruby
require_relative "blockchain"

an, binh, tho_dao = Wallet.generate, Wallet.generate, Wallet.generate
chain = Blockchain.new(initial_difficulty: 4)

2.times { chain.mine_block(an.address) }           # An đào 2 block, nhận 100
puts "An: #{chain.balance(an.address)}"

tx1 = Transaction.new(from: an.address, to: binh.address, amount: 30, fee: 1, nonce: 0).sign(an)
tx2 = Transaction.new(from: an.address, to: binh.address, amount: 20, fee: 3, nonce: 1).sign(an)
chain.add_transaction(tx1)
chain.add_transaction(tx2)
puts "mempool: #{chain.mempool.size} giao dịch"

def try
  yield
rescue Blockchain::InvalidTransaction => e
  puts "  bị từ chối: #{e.message}"
end

puts "An tiêu quá số dư:"
try { chain.add_transaction(Transaction.new(from: an.address, to: binh.address, amount: 60, nonce: 2).sign(an)) }

puts "Bình giả mạo giao dịch của An:"
draft = Transaction.new(from: an.address, to: binh.address, amount: 40, nonce: 2)
fake = Transaction.new(from: an.address, to: binh.address, amount: 40, nonce: 2,
                       public_key: binh.public_key_hex, signature: binh.sign(draft.payload))
try { chain.add_transaction(fake) }

block = chain.mine_block(tho_dao.address)
puts "block ##{block.height}: #{block.transactions.size} giao dịch, hash #{block.hash[0, 16]}…"
puts "An: #{chain.balance(an.address)}, Bình: #{chain.balance(binh.address)}, thợ đào: #{chain.balance(tho_dao.address)}"

puts "Gửi lại y nguyên tx1 (replay):"
try { chain.add_transaction(tx1) }
```

```bash
ruby demo_tx.rb
```
```
An: 100
mempool: 2 giao dịch
An tiêu quá số dư:
  bị từ chối: không đủ số dư
Bình giả mạo giao dịch của An:
  bị từ chối: chữ ký sai
block #3: 3 giao dịch, hash 00008dc62b937e42…
An: 46, Bình: 50, thợ đào: 54
Gửi lại y nguyên tx1 (replay):
  bị từ chối: sai nonce
```

Kiểm tra lại các con số:

- An đào 2 block: 2 × 50 = **100**.
- An gửi 30 (phí 1) và 20 (phí 3): 100 − 31 − 23 = **46**.
- Giao dịch thứ ba gửi 60: An chỉ còn 46 sau hai giao dịch đang chờ, bị từ chối dù trạng thái chính thức vẫn là 100.
- Bình ký bằng khóa của mình nhưng ghi người gửi là An: khóa công khai của Bình không băm ra địa chỉ của An, bị từ chối.
- Block #3 có 3 giao dịch: coinbase + 2 giao dịch của An. Thợ đào nhận 50 + 1 + 3 = **54**.
- Gửi lại tx1: nonce của An giờ là 2, tx1 có nonce 0, bị từ chối.

Tổng tiền trong hệ thống: 46 + 50 + 54 = 150 = 3 block × 50. Không đồng nào sinh ra hay mất đi ngoài phần thưởng block. Đây là một **bất biến** (invariant) đáng viết thành test.

#### Tóm tắt

- Mô hình tài khoản giữ bảng số dư và nonce. UTXO của Bitcoin giữ danh sách "tờ tiền" chưa tiêu.
- Giao dịch ký trên mọi trường trừ chữ ký. Khóa công khai phải băm ra đúng địa chỉ người gửi.
- `nonce` chống phát lại và giữ thứ tự giao dịch của mỗi tài khoản.
- Trạng thái không nằm trong block, nó được tính bằng cách chạy lại mọi giao dịch. Mọi luật phải tất định.
- Mempool giữ giao dịch chờ, thợ đào chọn theo phí, block sai một giao dịch là sai cả block.

Blockchain mini đã hoàn chỉnh, nhưng mới chạy trong một process. Bài tiếp theo đưa nó lên **mạng**: nhiều node, mỗi node một bản sao, tự lan truyền giao dịch và block, và tự thống nhất khi bất đồng.
