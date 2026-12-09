---
layout: post
title:  "347. Blockchain từ khái niệm tới thực hành (Bài 7: Mạng ngang hàng và đồng thuận)."
date:   2026-12-06 14:06:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ruby]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Đến bài 6, blockchain mini chạy trong một process duy nhất. Một sổ cái mà chỉ một máy giữ thì chẳng khác gì database. Bài này đưa nó lên mạng: 3 node chạy độc lập, tự lan truyền giao dịch và block cho nhau, cùng đào, và khi hai node đào trúng cùng lúc, tự thống nhất chuỗi nào là chuỗi đúng. Đây là phần "phi tập trung" của blockchain.

#### Node làm những việc gì

Mỗi node trong mạng Bitcoin hay Ethereum làm cùng một vòng lặp:

1. **Nhận giao dịch** từ ví hoặc từ node khác. Kiểm tra. Hợp lệ thì đưa vào mempool và **chuyển tiếp** cho các node mình biết.
2. **Nhận block** từ node khác. Kiểm tra toàn bộ: PoW, độ khó, từng giao dịch. Hợp lệ thì nối vào chuỗi và chuyển tiếp.
3. **Đào** (nếu là thợ đào): gom giao dịch trong mempool thành block, tìm nonce, đào xong thì phát cho mọi người.
4. **Khi bất đồng**: chọn chuỗi có tổng công lớn nhất.

Cách lan truyền này gọi là **gossip** (tin đồn): mỗi node chỉ nói với vài node hàng xóm, hàng xóm lại nói với hàng xóm của họ. Mạng Bitcoin có hàng chục nghìn node, mỗi node chỉ giữ khoảng vài chục kết nối, nhưng một block mới vẫn lan tới gần hết mạng trong vài giây.

Điểm cốt lõi: **không node nào tin node nào**. Mọi thứ nhận được đều được kiểm tra lại từ đầu. Một node gian lận có thể gửi rác, nhưng rác bị từ chối ngay ở hàng xóm đầu tiên.

Không phải node nào cũng giống nhau:

| Loại node | Lưu gì | Kiểm tra gì |
|---|---|---|
| Full node | Toàn bộ block (có thể xóa block cũ sau khi đã kiểm tra, gọi là pruned) | Mọi thứ |
| Archive node (Ethereum) | Toàn bộ trạng thái ở mọi block trong quá khứ | Mọi thứ, trả lời được "số dư của X ở block 10 triệu" |
| Light client | Chỉ header | PoW của header, giao dịch của mình qua bằng chứng Merkle (bài 2) |
| Thợ đào / validator | Như full node | Như full node, và tạo block mới |

#### Fork: khi hai thợ đào trúng cùng lúc

Thông tin cần thời gian để lan. Nếu thợ đào A và thợ đào B đều tìm ra block #9 cách nhau một giây, một nửa mạng nhận block của A trước, nửa kia nhận của B trước. Chuỗi tách làm hai nhánh, gọi là **fork**.

![Fork ở block 9, nhánh dưới đào được block 10 trước nên thắng, block 9 của nhánh trên bị bỏ]({{ site.baseurl }}/assets/images/post_347/fork.svg)

Luật giải quyết rất đơn giản: **mỗi node đi theo chuỗi có tổng công lớn nhất** mà nó thấy (thường được gọi là "chuỗi dài nhất", nhưng chính xác là nặng nhất, vì độ khó mỗi block có thể khác nhau). Trong lúc hai nhánh bằng nhau, mỗi thợ đào đào tiếp trên nhánh mình nhận trước. Khi một nhánh có block #10, nhánh đó nặng hơn, mọi node chuyển sang. Block #9 của nhánh thua bị bỏ, gọi là **stale block** (hay orphan block), thợ đào của nó mất phần thưởng.

Việc chuyển từ nhánh này sang nhánh kia gọi là **reorg** (tổ chức lại chuỗi). Giao dịch nằm trong block bị bỏ sẽ quay về mempool, chờ được đưa vào block khác. Đó là lý do `replace_chain` ở bài 6 có đoạn đưa giao dịch của các block bị bỏ trở lại mempool.

#### Xác nhận và tấn công 51%

Vì block mới nhất có thể bị reorg, người nhận tiền không coi giao dịch là chắc chắn ngay khi nó vào block. Họ chờ thêm vài block nữa được đào chồng lên, mỗi block là một **xác nhận** (confirmation). Càng nhiều xác nhận, càng khó đảo ngược. Sàn giao dịch Bitcoin thường đợi 3–6 xác nhận (30–60 phút) trước khi ghi nhận tiền nạp.

Đảo ngược một giao dịch đã có 6 xác nhận nghĩa là: đào lại block chứa nó và 6 block sau, đồng thời vượt mặt cả mạng đang tiếp tục đào chuỗi thật. Kẻ tấn công chỉ làm được nếu nắm **hơn một nửa sức đào** toàn mạng. Đó là **tấn công 51%**:

1. Kẻ gian gửi 100 BTC cho sàn giao dịch, đổi sang tiền khác và rút đi.
2. Cùng lúc, hắn bí mật đào một chuỗi riêng, trong đó 100 BTC kia được gửi về ví khác của chính hắn.
3. Khi chuỗi riêng dài hơn chuỗi công khai, hắn phát nó ra. Mọi node theo luật chuỗi nặng nhất chuyển sang chuỗi của hắn. Giao dịch gửi sàn biến mất. Hắn tiêu được cùng một số tiền hai lần.

Với Bitcoin, thuê đủ sức đào để làm việc này gần như không thể. Nhưng các blockchain PoW nhỏ đã bị tấn công thật: Ethereum Classic bị tấn công 51% nhiều lần trong năm 2020, mỗi lần đảo ngược hàng nghìn block. Bảo mật của PoW tỉ lệ với tổng sức đào, chain càng nhỏ càng dễ bị tấn công.

Lưu ý: kể cả nắm 51%, kẻ gian **không thể** tiêu tiền của người khác, vì hắn không có khóa bí mật của họ, và mọi node vẫn từ chối giao dịch chữ ký sai. Hắn chỉ đảo ngược được giao dịch **của chính hắn**, hoặc chặn không cho giao dịch của người khác vào block.

#### Viết node

Node của blockchain mini dùng TCP thuần và JSON: mỗi kết nối gửi một dòng JSON (yêu cầu), nhận một dòng JSON (trả lời), rồi đóng. Có 5 loại thông điệp:

| Thông điệp | Ý nghĩa |
|---|---|
| `hello` | "Tôi là node ở cổng X, thêm tôi vào danh sách" |
| `get_chain` | "Gửi tôi toàn bộ chuỗi của bạn" |
| `balance` | Ví hỏi số dư và nonce kế tiếp |
| `tx` | Một giao dịch mới |
| `block` | Một block mới, kèm cổng của node gửi |

File `node.rb`:

```ruby
require "socket"
require "monitor"
require "json"
require "optparse"
require_relative "blockchain"

class Node
  def initialize(port:, peers:, miner: nil, difficulty: 5)
    @port = port
    @peers = peers.to_set
    @miner = miner
    @chain = Blockchain.new(initial_difficulty: difficulty)
    @lock = Monitor.new
  end

  def start
    server = TCPServer.new("127.0.0.1", @port) # báo lỗi ngay nếu cổng đã bị chiếm
    log "đang nghe ở cổng #{@port}, peers: #{@peers.to_a.inspect}"
    Thread.new { serve(server) }
    @peers.each { |peer| send_to(peer, type: "hello", port: @port) }
    sync_from_peers
    @miner ? mine_forever : sleep
  end

  private

  def log(msg) = puts("[#{@port}] #{msg}")

  # ---------- server: mỗi kết nối là một dòng JSON hỏi, một dòng JSON đáp ----------
  def serve(server)
    loop do
      Thread.new(server.accept) do |sock|
        request = JSON.parse(sock.gets)
        sock.puts JSON.generate(handle(request))
      rescue => e
        sock.puts JSON.generate(error: e.message)
      ensure
        sock.close
      end
    end
  end

  def handle(msg)
    case msg["type"]
    when "hello"
      @peers << msg["port"]
      log "peer mới: #{msg["port"]}"
      { ok: true }
    when "get_chain"
      @lock.synchronize { { blocks: @chain.blocks.map(&:to_h) } }
    when "balance"
      @lock.synchronize do
        addr = msg["address"]
        pending = @chain.mempool.count { _1.from == addr }
        { balance: @chain.balance(addr), nonce: @chain.state.nonces[addr] + pending,
          height: @chain.height, tip: @chain.tip.hash[0, 12] }
      end
    when "tx"
      receive_transaction(Transaction.from_h(msg["tx"]))
    when "block"
      receive_block(Block.from_h(msg["block"]), msg["from"])
    else
      { error: "không hiểu lệnh #{msg["type"]}" }
    end
  end
```

Server mở một thread cho mỗi kết nối. Nhiều thread cùng đọc ghi chuỗi block, nên mọi thao tác trên `@chain` đều nằm trong `@lock.synchronize`. Dùng `Monitor` thay vì `Mutex` vì `Monitor` cho phép cùng một thread khóa lồng nhau mà không tự chặn chính mình.

`balance` trả về nonce kế tiếp **có tính cả giao dịch đang chờ** trong mempool, để ví gửi hai giao dịch liền nhau không bị trùng nonce. Ví Ethereum cũng hỏi node như vậy (`eth_getTransactionCount` với tham số `pending`).

Phần gửi đi và lan truyền:

```ruby
  # ---------- client ----------
  def send_to(peer, msg)
    TCPSocket.open("127.0.0.1", peer) do |sock|
      sock.puts JSON.generate(msg)
      JSON.parse(sock.gets)
    end
  rescue SystemCallError
    nil # peer đang tắt, bỏ qua
  end

  def broadcast(msg, except: nil)
    (@peers.to_a - [except]).each { |peer| Thread.new { send_to(peer, msg) } }
  end

  # ---------- giao dịch và block đến ----------
  def receive_transaction(tx)
    known = @lock.synchronize do
      next true if @chain.mempool.any? { _1.id == tx.id }

      @chain.add_transaction(tx)
      false
    end
    return { ok: true } if known

    log "nhận giao dịch #{tx.id[0, 8]}: #{tx.amount} từ #{tx.from[0, 10]}… tới #{tx.to[0, 10]}…"
    broadcast({ type: "tx", tx: tx.to_h })
    { ok: true, id: tx.id }
  rescue Blockchain::InvalidTransaction => e
    { error: e.message }
  end
```

`receive_transaction` chỉ chuyển tiếp giao dịch **chưa từng thấy**. Thiếu kiểm tra này, node A gửi cho B, B gửi lại cho A, A lại gửi cho B… mãi mãi.

Phần nhận block, nơi xử lý fork:

```ruby
  def receive_block(block, from)
    status = @lock.synchronize do
      if @chain.blocks.any? { _1.hash == block.hash } then :known
      elsif block.prev_hash == @chain.tip.hash then @chain.add_block(block) && :added
      elsif block.height > @chain.height then :ahead
      else :stale
      end
    end

    case status
    when :added
      log "nhận block ##{block.height} #{block.hash[0, 12]} từ #{from}"
      broadcast({ type: "block", block: block.to_h, from: @port }, except: from)
    when :ahead
      log "block ##{block.height} từ #{from} đi trước mình, tải cả chuỗi"
      sync_from(from)
    end
    { ok: true, status: status }
  rescue Blockchain::InvalidBlock => e
    log "từ chối block từ #{from}: #{e.message}"
    { error: e.message }
  end

  def sync_from(peer)
    reply = send_to(peer, type: "get_chain") or return
    blocks = reply["blocks"].map { Block.from_h(_1) }
    replaced = @lock.synchronize { @chain.replace_chain(blocks) }
    log "chuyển sang chuỗi của #{peer}, cao #{blocks.last.height}" if replaced
  rescue ArgumentError => e
    log "chuỗi từ #{peer} không hợp lệ: #{e.message}"
  end

  def sync_from_peers = @peers.each { sync_from(_1) }
```

Block đến rơi vào một trong bốn trường hợp:

- **`:known`**: đã có, bỏ qua (và không chuyển tiếp, tránh vòng lặp).
- **`:added`**: nối thẳng vào đỉnh chuỗi của mình. Kiểm tra trong `add_block`, hợp lệ thì chuyển tiếp cho các node khác, trừ node vừa gửi.
- **`:ahead`**: block cao hơn đỉnh của mình nhưng không nối vào đỉnh. Nghĩa là node kia đang ở một nhánh khác, hoặc mình bị thiếu block. Tải toàn bộ chuỗi của node đó, `replace_chain` sẽ kiểm tra lại từ genesis và chỉ đổi nếu chuỗi đó **nặng hơn**.
- **`:stale`**: block cũ thuộc nhánh khác, nhẹ hơn hoặc bằng chuỗi của mình. Bỏ qua.

Tải toàn bộ chuỗi mỗi lần lệch nhánh là cách làm rất phí, chỉ chấp nhận được với blockchain đồ chơi. Node thật chỉ hỏi "từ block chung gần nhất của chúng ta trở đi, bạn có những header nào", tải header trước, kiểm tra PoW, rồi mới tải phần thân block.

Cuối cùng là vòng đào:

```ruby
  # ---------- đào ----------
  def mine_forever
    loop do
      block, pool_size = @lock.synchronize { [@chain.candidate_block(@miner), @chain.mempool.size] }
      # làm lại block ứng viên nếu có block mới ở đỉnh hoặc có giao dịch mới
      stale = -> { @lock.synchronize { @chain.tip.hash != block.prev_hash || @chain.mempool.size != pool_size } }
      found = block.mine!(stop: stale)
      next unless found

      added = @lock.synchronize do
        @chain.tip.hash == block.prev_hash && @chain.add_block(block)
      rescue Blockchain::InvalidBlock
        false
      end
      next unless added

      log "đào được block ##{block.height} #{block.hash[0, 12]} (#{block.transactions.size - 1} giao dịch, độ khó #{block.difficulty})"
      broadcast({ type: "block", block: block.to_h, from: @port })
    end
  end
end

if $PROGRAM_NAME == __FILE__
  opts = { peers: [], difficulty: 5 }
  OptionParser.new do |o|
    o.on("--port PORT", Integer)
    o.on("--peers LIST", Array) { |v| opts[:peers] = v.map(&:to_i) }
    o.on("--miner ADDRESS")
    o.on("--difficulty N", Integer)
  end.parse!(into: opts)
  $stdout.sync = true
  Node.new(**opts).start
end
```

Lambda `stale` là lý do `mine!` ở bài 6 có tham số `stop`. Cứ 10.000 lần thử, thợ đào hỏi: "có ai vừa đào xong block ở độ cao này chưa, hoặc có giao dịch mới không?". Nếu có, tiếp tục đào block cũ là phí công (block cũ sẽ là stale) hoặc bỏ lỡ phí giao dịch mới, nên bỏ và làm block ứng viên mới. Thợ đào Bitcoin thật cũng cập nhật block ứng viên liên tục như vậy.

#### Ví dòng lệnh

File `cli.rb` để tạo ví, xem số dư và gửi tiền qua một node bất kỳ:

```ruby
require "socket"
require "json"
require_relative "transaction"

def call(port, msg)
  TCPSocket.open("127.0.0.1", port) do |sock|
    sock.puts JSON.generate(msg)
    JSON.parse(sock.gets)
  end
end

command, *args = ARGV
node = Integer(ENV.fetch("NODE", "3001"))

case command
when "new-wallet"            # ruby cli.rb new-wallet an.pem
  wallet = Wallet.generate
  wallet.save(args[0])
  puts wallet.address
when "address"               # ruby cli.rb address an.pem
  puts Wallet.load(args[0]).address
when "balance"               # ruby cli.rb balance 0xabc...
  puts JSON.generate(call(node, type: "balance", address: args[0]))
when "send"                  # ruby cli.rb send an.pem 0xdef... 10 1
  wallet = Wallet.load(args[0])
  info = call(node, type: "balance", address: wallet.address)
  tx = Transaction.new(from: wallet.address, to: args[1], amount: Integer(args[2]),
                       fee: Integer(args[3] || 0), nonce: info["nonce"]).sign(wallet)
  puts JSON.generate(call(node, type: "tx", tx: tx.to_h))
else
  abort "lệnh: new-wallet FILE | address FILE | balance ADDRESS | send FILE TO AMOUNT [FEE]"
end
```

Để ý: **khóa bí mật không bao giờ rời khỏi máy chạy `cli.rb`**. Giao dịch được ký ở ví rồi mới gửi đi. Node chỉ nhận giao dịch đã ký. Đây đúng là cách MetaMask làm việc với node Ethereum.

#### Chạy mạng 3 node

Tạo ba ví:

```bash
ruby cli.rb new-wallet an.pem      # An sẽ đào ở node 3001
ruby cli.rb new-wallet binh.pem    # Bình chỉ nhận tiền
ruby cli.rb new-wallet chi.pem     # Chi sẽ đào ở node 3002
```

Mở ba terminal (hoặc ba tab), mỗi cái chạy một node. Node 3003 không đào, chỉ giữ sổ:

```bash
# terminal 1
ruby node.rb --port 3001 --peers 3002,3003 --miner $(ruby cli.rb address an.pem)
```
```bash
# terminal 2
ruby node.rb --port 3002 --peers 3001,3003 --miner $(ruby cli.rb address chi.pem)
```
```bash
# terminal 3
ruby node.rb --port 3003 --peers 3001,3002
```

Đợi chừng 15 giây cho vài block được đào, rồi ở terminal thứ tư, An gửi Bình hai lần, qua node 3003:

```bash
NODE=3003 ruby cli.rb balance $(ruby cli.rb address an.pem)
```
```
{"balance":300,"nonce":0,"height":10,"tip":"00000c4ba945"}
```
```bash
NODE=3003 ruby cli.rb send an.pem $(ruby cli.rb address binh.pem) 25 2
NODE=3003 ruby cli.rb send an.pem $(ruby cli.rb address binh.pem) 5 1
```
```
{"ok":true,"id":"3b465200624c79676fea1dc06558a487e2d36d741b0bb9aa8f223d1d7af02655"}
{"ok":true,"id":"67b0dbe8eef20e095c9f1232cbc0b8694b37ab749a7a11ca15fb08ba7c92fed4"}
```

Đợi thêm vài block, hỏi số dư của Bình ở cả ba node:

```bash
for p in 3001 3002 3003; do NODE=$p ruby cli.rb balance $(ruby cli.rb address binh.pem); done
```
```
{"balance":30,"nonce":0,"height":13,"tip":"0000002f43bc"}
{"balance":30,"nonce":0,"height":13,"tip":"0000002f43bc"}
{"balance":30,"nonce":0,"height":13,"tip":"0000002f43bc"}
```

Ba node độc lập, không ai ra lệnh cho ai, cùng ở block 13 với cùng hash đỉnh, cùng tin Bình có 30. An còn 300 − 27 − 6 = 267, và Bình thử gửi 100 khi chỉ có 30 thì bị node từ chối với `{"error":"không đủ số dư"}`.

#### Đọc log: một fork thật

Phần thú vị nằm trong log. Đây là log thật của lần chạy trên, cắt đoạn từ block 8. Node 3001 (An đào):

```
[3001] đào được block #8 000009b71075 (0 giao dịch, độ khó 5)
[3001] đào được block #9 0000002321a0 (0 giao dịch, độ khó 5)
[3001] block #10 từ 3002 đi trước mình, tải cả chuỗi
[3001] đào được block #10 000005362516 (0 giao dịch, độ khó 5)
[3001] nhận giao dịch 3b465200: 25 từ 0xad4ac326… tới 0xda360ec4…
[3001] nhận giao dịch 67b0dbe8: 5 từ 0xad4ac326… tới 0xda360ec4…
[3001] block #11 từ 3002 đi trước mình, tải cả chuỗi
[3001] block #11 từ 3003 đi trước mình, tải cả chuỗi
[3001] chuyển sang chuỗi của 3002, cao 11
```

Node 3002 (Chi đào):

```
[3002] nhận block #8 000009b71075 từ 3001
[3002] đào được block #9 00000058d65f (0 giao dịch, độ khó 5)
[3002] đào được block #10 00000c4ba945 (0 giao dịch, độ khó 5)
[3002] nhận giao dịch 3b465200: 25 từ 0xad4ac326… tới 0xda360ec4…
[3002] nhận giao dịch 67b0dbe8: 5 từ 0xad4ac326… tới 0xda360ec4…
[3002] đào được block #11 00000087ed79 (2 giao dịch, độ khó 6)
```

Node 3003 (chỉ giữ sổ):

```
[3003] nhận block #9 0000002321a0 từ 3001
[3003] block #10 từ 3002 đi trước mình, tải cả chuỗi
[3003] chuyển sang chuỗi của 3002, cao 10
```

Chuyện đã xảy ra:

1. Ở độ cao 9, cả hai thợ đào trúng gần như cùng lúc: 3001 có `0000002321a0`, 3002 có `00000058d65f`. **Fork.**
2. Node 3003 nhận block của 3001 trước, đi theo nhánh của An.
3. Node 3002 đào được block #10 trên nhánh của mình trước. Nhánh này giờ nặng hơn.
4. Node 3003 thấy block #10 không nối vào đỉnh của mình, tải chuỗi của 3002, thấy nặng hơn, **reorg** sang nhánh của Chi.
5. Node 3001 cũng đào được một block #10 của riêng mình nhưng đã muộn. Đến block #11 (block chứa hai giao dịch của An, độ khó đã tự tăng lên 6), nó chịu thua và chuyển sang nhánh của 3002. Hai block #9 và #10 của An trở thành stale, phần thưởng 100 đồng của An biến mất.

Ba node không cần họp bàn, không cần ai làm trọng tài. Mỗi node chỉ áp dụng cùng một luật, "theo chuỗi nặng nhất", và tự hội tụ về cùng một lịch sử. Đây là **đồng thuận Nakamoto**.

Khi chạy, log của bạn sẽ khác vì đào là ngẫu nhiên, nhưng chạy vài phút gần như chắc chắn bạn sẽ thấy một fork.

#### Blockchain mini còn thiếu gì

Blockchain mini giờ đã có mọi khái niệm cốt lõi, nhưng còn rất xa một hệ thống thật:

- **Không lưu xuống đĩa**: tắt node là mất chuỗi (node khởi động lại sẽ tải từ peer).
- **Không tự tìm peer**: phải truyền danh sách cổng bằng tay. Node Bitcoin hỏi các DNS seed và hỏi peer về các peer khác.
- **Không chống tấn công từ chối dịch vụ**: một node gửi JSON 1 GB hay mở hàng nghìn kết nối là sập. Node thật giới hạn kích thước, giới hạn kết nối, chấm điểm và cấm peer xấu.
- **Đồng bộ kém hiệu quả**: tải cả chuỗi mỗi lần lệch nhánh.
- **Chỉ chạy trên localhost**: mọi thứ gắn với `127.0.0.1`.

Đó đều là kỹ thuật phần mềm, không phải ý tưởng mới. Còn một vấn đề lớn hơn mà ta đã thấy rõ trong log: mỗi node đốt CPU liên tục, và hai block #9, #10 của An được đào xong rồi bị vứt bỏ. Proof of Work đổi điện năng lấy an toàn. Có cách nào an toàn mà không đốt điện không? Đó là câu hỏi của bài tiếp theo: **Proof of Stake** và các cơ chế đồng thuận khác.

#### Tóm tắt

- Node nhận, kiểm tra lại từ đầu, và lan truyền giao dịch, block. Không node nào tin node nào.
- Fork xảy ra khi hai block cùng độ cao xuất hiện gần nhau. Mọi node theo chuỗi nặng nhất, nhánh thua bị bỏ, giao dịch quay lại mempool.
- Chờ nhiều xác nhận để giảm rủi ro reorg. Kẻ nắm trên 50% sức đào có thể đảo ngược giao dịch của chính hắn.
- Khóa bí mật chỉ ở ví, node chỉ nhận giao dịch đã ký.
