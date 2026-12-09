---
layout: post
title:  "344. Blockchain từ khái niệm tới thực hành (Bài 4: Block và chuỗi block)."
date:   2026-12-06 14:03:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ruby]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Đã có hàm băm (bài 2) và chữ ký số (bài 3). Bài này ghép chúng thành cấu trúc mà blockchain được đặt tên theo: các **block** chứa giao dịch, mỗi block giữ hash của block trước, tạo thành một **chuỗi**. Ta sẽ thấy vì sao cấu trúc này phát hiện được mọi sửa đổi, và vì sao chỉ phát hiện thôi là chưa đủ.

#### Một block gồm những gì

Block có hai phần:

- **Header** (phần đầu): vài trường nhỏ mô tả block.
- **Body** (phần thân): danh sách giao dịch.

Header của blockchain mini (phiên bản đầu tiên):

| Trường | Ý nghĩa |
|---|---|
| `height` | Số thứ tự block, block đầu tiên là 0 |
| `prev_hash` | Hash của block ngay trước. Đây là "mắt xích" |
| `timestamp` | Thời điểm tạo block (giây kể từ 1/1/1970) |
| `merkle_root` | Gốc Merkle của mọi giao dịch trong block (bài 2) |

**Hash của block** là hash của header. Nó không băm trực tiếp danh sách giao dịch, nhưng vì header chứa gốc Merkle, sửa bất kỳ giao dịch nào cũng làm gốc Merkle đổi, kéo theo hash block đổi.

Bitcoin cũng làm đúng như vậy: header Bitcoin dài cố định 80 byte gồm phiên bản, hash block trước, gốc Merkle, thời gian, độ khó và nonce (hai trường cuối là chủ đề bài 5). Nhờ header nhỏ, một ví nhẹ chỉ cần tải header của toàn bộ lịch sử, khoảng vài chục MB, thay vì hàng trăm GB giao dịch.

![Ba block nối nhau: mỗi header chứa prev_hash trỏ về hash của block trước]({{ site.baseurl }}/assets/images/post_344/chuoi-block.svg)

#### Vì sao nối bằng hash lại an toàn

Giả sử ai đó sửa một giao dịch trong block 1:

1. Gốc Merkle của block 1 đổi.
2. Hash của block 1 đổi.
3. Block 2 vẫn giữ `prev_hash` là hash **cũ** của block 1. Mắt xích gãy.

Muốn che giấu, kẻ gian phải sửa `prev_hash` của block 2, khiến hash block 2 đổi, rồi phải sửa block 3, và cứ thế tới block cuối cùng. Nói cách khác: **hash của block mới nhất đại diện cho toàn bộ lịch sử**. Hai người chỉ cần so một hash 32 byte là biết họ có cùng lịch sử từ đầu tới giờ hay không.

Block số 0 không có block trước. Nó được gọi là **genesis block**, được viết cứng trong code của mọi node. Genesis block của Bitcoin được đào ngày 3/1/2009, chứa dòng chữ lấy từ tiêu đề báo The Times hôm đó về việc ngân hàng Anh được cứu trợ lần hai.

#### Viết Block và Blockchain

Phiên bản này cố ý đơn giản: giao dịch chỉ là chuỗi chữ. Bài 6 sẽ thay bằng giao dịch có chữ ký. Tạo file `block_v1.rb` (giữ tên `v1` vì bài sau sẽ viết lại):

```ruby
require "digest"
require_relative "merkle"

class Block
  attr_reader :height, :prev_hash, :timestamp, :transactions, :merkle_root, :hash

  def initialize(height:, prev_hash:, transactions:, timestamp: Time.now.to_i)
    @height, @prev_hash, @timestamp = height, prev_hash, timestamp
    @transactions = transactions
    @merkle_root = Merkle.root(transactions.map { Merkle.hash(_1) })
    @hash = compute_hash
  end

  def header = [height, prev_hash, timestamp, merkle_root].join("|")
  def compute_hash = Digest::SHA256.hexdigest(header)
end

class Blockchain
  attr_reader :blocks

  def initialize
    @blocks = [Block.new(height: 0, prev_hash: "0" * 64, transactions: [], timestamp: 1_767_225_600)]
  end

  def add(transactions)
    block = Block.new(height: blocks.last.height + 1, prev_hash: blocks.last.hash,
                      transactions: transactions)
    blocks << block
    block
  end

  def valid?
    blocks.each_cons(2).all? do |prev, block|
      block.merkle_root == Merkle.root(block.transactions.map { Merkle.hash(_1) }) &&
        block.hash == block.compute_hash &&
        block.prev_hash == prev.hash
    end
  end
end
```

Những điểm cần để ý:

- `header` nối các trường bằng dấu `|` rồi băm. Thực tế các blockchain mã hóa header thành chuỗi byte có định dạng chặt chẽ, để mọi phần mềm, mọi ngôn ngữ đều ra cùng một hash. Với ta, chuỗi nối là đủ.
- Genesis block có `prev_hash` toàn số 0 và `timestamp` cố định (1/1/2026). Thời gian phải cố định để mọi node tạo ra **cùng** genesis block, cùng hash. Bài 7 sẽ cần điều này.
- `valid?` kiểm tra ba điều cho từng cặp block liền nhau: gốc Merkle khớp với giao dịch, hash khớp với header, và `prev_hash` khớp với block trước. `each_cons(2)` trả về các cặp `[b0, b1], [b1, b2], …`.
- `@hash` được tính một lần lúc tạo và lưu lại. `valid?` tính lại bằng `compute_hash` để so. Nếu ai đó sửa dữ liệu trong block, hai giá trị lệch nhau.

#### Thử sửa lịch sử

File `demo_v1.rb`:

```ruby
require_relative "block_v1"

chain = Blockchain.new
chain.add(["An gửi Bình 10", "Bình gửi Chi 3"])
chain.add(["Chi gửi Dũng 7"])
chain.add(["Dũng gửi An 1"])

chain.blocks.each do |b|
  puts "##{b.height}  prev=#{b.prev_hash[0, 10]}…  hash=#{b.hash[0, 10]}…  #{b.transactions.join(", ")}"
end
puts "hợp lệ? #{chain.valid?}"

# Sửa lén giao dịch trong block 1
chain.blocks[1].transactions[0] = "An gửi Bình 1000"
puts "sau khi sửa block 1: hợp lệ? #{chain.valid?}"

# Kẻ gian tính lại mọi thứ từ block 1 trở đi
forged = Blockchain.new
chain.blocks.drop(1).each { forged.add(_1.transactions) }
puts "chuỗi giả, tính lại hash: hợp lệ? #{forged.valid?}"
```

```bash
ruby demo_v1.rb
```
```
#0  prev=0000000000…  hash=d56e002707…  
#1  prev=d56e002707…  hash=e399833df9…  An gửi Bình 10, Bình gửi Chi 3
#2  prev=e399833df9…  hash=ef3e39d767…  Chi gửi Dũng 7
#3  prev=ef3e39d767…  hash=51c50b98d3…  Dũng gửi An 1
hợp lệ? true
sau khi sửa block 1: hợp lệ? false
chuỗi giả, tính lại hash: hợp lệ? true
```

Hash genesis của bạn sẽ giống hệt `d56e002707…` vì nó cố định. Các block sau khác vì có `timestamp` lúc chạy.

Nhìn cột `prev` và `hash`: `prev` của mỗi block chính là `hash` của dòng ngay trên. Đó là toàn bộ "chuỗi" trong blockchain.

Hai dòng cuối là điểm mấu chốt của bài:

- Sửa một giao dịch trong block cũ thì **bị phát hiện ngay**.
- Nhưng kẻ gian chỉ cần **tính lại hash** cho block bị sửa và mọi block sau, là được một chuỗi hoàn toàn hợp lệ. Máy tính tính SHA-256 hàng triệu lần mỗi giây, viết lại cả nghìn block mất chưa tới một giây.

Vậy nếu có hai chuỗi cùng hợp lệ, chuỗi thật và chuỗi giả, node nên tin chuỗi nào?

#### Chuỗi hash chưa đủ

Chuỗi hash cho ta **tính toàn vẹn**: hai bên có cùng hash đỉnh thì chắc chắn có cùng lịch sử. Nhưng nó không cho ta biết **lịch sử nào là đúng**. Trong một hệ thống tập trung, câu trả lời đơn giản: tin bản của máy chủ. Trong mạng ngang hàng không có máy chủ, ta cần một luật mà:

1. Tạo block hợp lệ phải **tốn kém**, để không ai viết lại lịch sử trong một giây.
2. Mọi node, chỉ nhìn vào dữ liệu, đều chọn ra **cùng một** chuỗi.

Bitcoin giải cả hai bằng **Proof of Work**: mỗi block phải kèm bằng chứng đã tiêu tốn rất nhiều phép tính, và chuỗi "đúng" là chuỗi chứa nhiều công sức nhất. Đó là bài tiếp theo.

#### Những thứ block thật có thêm

Block của blockchain mini đủ để hiểu ý tưởng. Block thật có thêm vài thứ:

- **Giới hạn kích thước**: block Bitcoin giới hạn 4 triệu "weight unit" (khoảng 1–4 MB tùy loại giao dịch), block Ethereum giới hạn tổng lượng gas. Không có giới hạn, kẻ xấu gửi một block khổng lồ làm nghẹt mạng.
- **Kiểm tra thời gian**: Bitcoin yêu cầu `timestamp` lớn hơn trung vị của 11 block trước và không quá 2 giờ trong tương lai so với giờ của node.
- **State root** (Ethereum): ngoài gốc Merkle của giao dịch, header còn có gốc của toàn bộ trạng thái (số dư mọi tài khoản, dữ liệu mọi contract), và gốc của các receipt (kết quả thực thi). Nhờ vậy có thể chứng minh "tài khoản X có số dư Y ở block Z" bằng một bằng chứng Merkle.

#### Tóm tắt

- Block gồm header và danh sách giao dịch. Hash block là hash của header, header chứa gốc Merkle của giao dịch.
- Mỗi block giữ hash của block trước, nên hash block mới nhất đại diện cho cả lịch sử.
- Sửa lịch sử thì bị phát hiện, nhưng tính lại cả chuỗi lại quá dễ. Cần làm cho việc tạo block trở nên tốn kém.

Bài tiếp theo: **Proof of Work**, và lần đầu tiên ta sẽ "đào" một block.
