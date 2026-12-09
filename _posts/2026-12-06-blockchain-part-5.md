---
layout: post
title:  "345. Blockchain từ khái niệm tới thực hành (Bài 5: Proof of Work và đào block)."
date:   2026-12-06 14:04:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ruby]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Bài trước kết thúc với một vấn đề: viết lại cả chuỗi block chỉ mất chưa tới một giây. Bài này làm cho mỗi block **tốn công** để tạo ra, bằng cơ chế **Proof of Work** (PoW, bằng chứng công việc) mà Bitcoin dùng. Ta sẽ đào block thật bằng Ruby, đo thời gian, và viết luật tự điều chỉnh độ khó.

#### Câu đố

Luật mới: một block chỉ hợp lệ nếu **hash của nó bắt đầu bằng một số chữ số 0 nhất định**. Số chữ số 0 đó gọi là **độ khó** (difficulty).

Nhưng hash là tất định: cùng header thì cùng hash. Để thử lại, header cần một trường không có ý nghĩa gì ngoài việc được thay đổi: **nonce** (number used once). Thợ đào tăng nonce lên 1, băm lại, kiểm tra, rồi lặp lại cho tới khi gặp hash đạt yêu cầu.

Vì hàm băm có hiệu ứng tuyết lở, không có cách nào đoán trước nonce nào sẽ thắng. Cách duy nhất là **thử**. Mỗi chữ số hex có 16 giá trị, nên xác suất một hash bắt đầu bằng `d` chữ số 0 là 1/16^d:

| Độ khó (số chữ số 0 hex) | Số lần thử trung bình |
|---|---|
| 1 | 16 |
| 2 | 256 |
| 3 | 4.096 |
| 4 | 65.536 |
| 5 | khoảng 1 triệu |
| 6 | khoảng 16,8 triệu |
| 7 | khoảng 268 triệu |

Và đây là phần hay: **tìm thì khó, kiểm tra thì dễ**. Thợ đào thử hàng triệu lần, nhưng node nhận block chỉ cần băm header **một lần** để xác nhận hash bắt đầu bằng đủ số 0. Đó là ý nghĩa của từ "bằng chứng": block mang theo bằng chứng rằng ai đó đã bỏ ra một lượng tính toán, và ai cũng kiểm tra được bằng chứng đó trong một micro giây.

Bitcoin thực tế không đếm số 0 mà so hash (xem như một số 256 bit) với một **target**: hash phải nhỏ hơn target. Cách đó điều chỉnh được độ khó mịn hơn, thay vì mỗi bước nhảy gấp 16 lần. Ý tưởng không đổi. Hash block Bitcoin ngày nay bắt đầu bằng khoảng 19–20 chữ số 0 hex.

#### Thêm PoW vào Block

Viết lại `Block` với hai trường mới `difficulty` và `nonce`, lưu ở file `block_v2.rb`:

```ruby
require "digest"
require_relative "merkle"

class Block
  attr_reader :height, :prev_hash, :timestamp, :transactions, :merkle_root,
              :difficulty, :nonce, :hash

  def initialize(height:, prev_hash:, transactions:, difficulty:, timestamp: Time.now.to_i, nonce: 0)
    @height, @prev_hash, @timestamp = height, prev_hash, timestamp
    @transactions, @difficulty, @nonce = transactions, difficulty, nonce
    @merkle_root = Merkle.root(transactions.map { Merkle.hash(_1) })
    @hash = compute_hash
  end

  def header = [height, prev_hash, timestamp, merkle_root, difficulty, nonce].join("|")
  def compute_hash = Digest::SHA256.hexdigest(header)
  def meets_target? = hash.start_with?("0" * difficulty)

  def mine!
    until meets_target?
      @nonce += 1
      @hash = compute_hash
    end
    self
  end
end
```

So với bài 4 chỉ có ba thay đổi:

- `difficulty` và `nonce` nằm **trong header**, nên được băm cùng. Kẻ gian không thể nói "block này độ khó 1" khi thực tế nó được đào với độ khó 5, vì đổi độ khó là đổi hash.
- `meets_target?` kiểm tra hash có đủ số 0 ở đầu không.
- `mine!` là vòng lặp "tăng nonce, băm lại" cho tới khi đạt.

Đo thời gian đào ở từng độ khó, file `demo_v2.rb`:

```ruby
require_relative "block_v2"
require "benchmark"

(1..6).each do |difficulty|
  block = Block.new(height: 1, prev_hash: "0" * 64, transactions: ["An gửi Bình 10"],
                    difficulty: difficulty)
  seconds = Benchmark.realtime { block.mine! }
  puts format("độ khó %d: nonce = %-9d %.3fs  %s", difficulty, block.nonce, seconds, block.hash[0, 20])
end
```

```bash
ruby demo_v2.rb
```
```
độ khó 1: nonce = 48        0.000s  070d013c99be25e846d9
độ khó 2: nonce = 315       0.000s  00f52e4022605cf6c2bb
độ khó 3: nonce = 8547      0.009s  0002fdd6535b2cfa9fe5
độ khó 4: nonce = 35728     0.035s  00004b5239c9488f003f
độ khó 5: nonce = 714675    0.696s  00000857311cacc64809
độ khó 6: nonce = 904925    0.875s  0000004ac56f1c6df289
```

Máy của mình (Apple M-series) băm được khoảng 1,1 triệu lần mỗi giây bằng Ruby. Lần chạy này độ khó 6 gặp may: chỉ cần khoảng 900 nghìn lần thử, trong khi trung bình là 16,8 triệu (khoảng 15 giây). Chạy lại vài lần bạn sẽ thấy thời gian dao động rất mạnh. Đào block giống mua vé số: mỗi lần thử có xác suất trúng như nhau, không phụ thuộc bạn đã thử bao nhiêu lần trước đó.

#### Vì sao PoW chống được sửa lịch sử

Quay lại kẻ gian ở bài 4. Muốn sửa một giao dịch trong block cách đỉnh 6 block, giờ hắn phải **đào lại** block đó và cả 6 block sau. Trong lúc hắn đào, cả mạng vẫn đào tiếp trên chuỗi thật. Hắn chỉ đuổi kịp nếu có **sức tính toán lớn hơn phần còn lại của mạng cộng lại**. Đó là nguồn gốc của khái niệm "tấn công 51%" mà bài 7 sẽ phân tích.

Để có cảm giác về quy mô: Ruby của ta băm khoảng 10^6 lần mỗi giây. Toàn mạng Bitcoin băm hơn 10^20 lần mỗi giây, bằng các máy chuyên dụng (ASIC) chỉ làm đúng một việc là tính SHA-256 hai lần. Viết lại dù chỉ một block Bitcoin cũng cần lượng điện năng của cả một quốc gia nhỏ trong 10 phút.

Mỗi block do đó mang theo một lượng **công** (work). Ta định nghĩa công của một block là số lần thử trung bình để tìm ra nó:

```ruby
# trong class Block
def work = 16**difficulty
```

Chuỗi có tổng công lớn nhất là chuỗi "đúng". Bài 7 sẽ dùng phương thức này khi các node bất đồng.

#### Tự điều chỉnh độ khó

Thêm máy đào thì mạng đào nhanh hơn, block ra dồn dập. Bớt máy đào thì block ra chậm. Để giữ nhịp đều, Bitcoin cứ **2016 block** (khoảng 2 tuần) lại xem các block vừa qua ra nhanh hay chậm so với mục tiêu 10 phút một block, rồi điều chỉnh target theo tỉ lệ đó (tối đa gấp 4 hoặc chia 4 mỗi lần).

Blockchain mini làm tương tự với con số nhỏ: mục tiêu 5 giây một block, xem lại sau mỗi 10 block. Vì độ khó của ta tăng giảm theo bậc 16 lần, luật điều chỉnh thô hơn: nhanh hơn gấp đôi thì tăng 1, chậm hơn gấp đôi thì giảm 1.

```ruby
BLOCK_TIME = 5             # muốn mỗi block mất ~5 giây
ADJUST_EVERY = 10          # xem lại độ khó sau mỗi 10 block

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

Phương thức này nhận cả chuỗi và trả về độ khó **bắt buộc** cho block kế tiếp. Điều quan trọng là nó chỉ dựa vào dữ liệu đã nằm trong chuỗi, nên mọi node tính ra cùng một con số. Khi nhận block từ người khác, node kiểm tra `block.difficulty == difficulty_after(chain)`. Thợ đào không thể tự chọn độ khó thấp cho dễ.

Lấy 10 block thì có 9 khoảng thời gian giữa chúng, nên `expected` nhân với 9 chứ không phải 10. Bitcoin có đúng lỗi "lệch một" (off-by-one) này từ phiên bản đầu: nó đo 2015 khoảng nhưng so với thời gian của 2016 khoảng. Vì đã thành luật đồng thuận, sửa nó cần cả mạng đồng ý nâng cấp, nên tới nay lỗi vẫn còn đó.

Phương thức này sẽ nằm trong lớp `Blockchain` hoàn chỉnh ở bài tiếp theo.

#### Thưởng cho thợ đào

Không ai bỏ tiền điện ra đào miễn phí. Block nào cũng có một giao dịch đặc biệt ở đầu, gọi là **coinbase**, tạo ra tiền mới và trả cho thợ đào:

- Bitcoin bắt đầu với thưởng 50 BTC mỗi block, cứ 210.000 block (khoảng 4 năm) lại giảm một nửa (halving). Từ đợt halving tháng 4/2024, thưởng là 3,125 BTC. Tổng cung vì thế dừng ở dưới 21 triệu BTC.
- Thợ đào còn nhận **phí** của mọi giao dịch trong block. Khi thưởng giảm dần về 0, phí sẽ là nguồn thu chính.

Đây là thiết kế kinh tế của Bitcoin: tấn công mạng tốn nhiều tiền hơn là đào trung thực rồi nhận thưởng. Blockchain mini sẽ thưởng cố định 50 đồng mỗi block cộng phí giao dịch, cài đặt ở bài 6.

#### Mặt trái của PoW

- **Điện năng**: mạng Bitcoin tiêu thụ điện ở mức tương đương một quốc gia cỡ trung. Đây là lý do chính Ethereum chuyển sang Proof of Stake năm 2022 (bài 8).
- **Tập trung hóa**: máy ASIC đắt, điện rẻ chỉ có ở vài nơi, và thợ đào nhỏ gom vào **pool** để có thu nhập đều. Vài pool lớn nhất chiếm phần lớn sức đào.
- **Chậm chốt**: block có thể bị thay thế nếu xuất hiện chuỗi nặng hơn, nên người nhận tiền phải chờ thêm vài block (bài 7).

#### Tóm tắt

- Proof of Work: block chỉ hợp lệ khi hash đạt điều kiện độ khó. Tìm ra cần hàng triệu lần thử, kiểm tra chỉ cần một lần băm.
- `nonce` là trường để thợ đào thay đổi. `difficulty` nằm trong header nên không gian lận được.
- Sửa lịch sử giờ cần đào lại mọi block sau đó, nhanh hơn cả mạng.
- Độ khó tự điều chỉnh để giữ nhịp ra block, tính toán chỉ từ dữ liệu trong chuỗi.

Đến giờ, giao dịch vẫn chỉ là chuỗi chữ. Bài tiếp theo thay chúng bằng **giao dịch thật**: có chữ ký, có số dư, có phí, và không ai tiêu được tiền của người khác.
