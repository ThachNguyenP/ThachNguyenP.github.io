---
layout: post
title:  "342. Blockchain từ khái niệm tới thực hành (Bài 2: Hàm băm và cây Merkle)."
date:   2026-12-06 14:01:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ruby]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Mảnh ghép đầu tiên của blockchain là **hàm băm** (hash function). Nó biến dữ liệu bất kỳ thành một chuỗi ngắn, cố định, gọi là **hash** hay "dấu vân tay". Block được nhận diện bằng hash, giao dịch được nhận diện bằng hash, các block nối với nhau bằng hash, và Proof of Work là một cuộc thi tìm hash. Hiểu hash là hiểu một nửa blockchain.

#### Hàm băm làm gì

Mở `irb` và thử:

```ruby
require "digest"

Digest::SHA256.hexdigest("hello")
# => "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"

Digest::SHA256.hexdigest("Hello")
# => "185f8db32271fe25f561a6fc938b2e264306ec304eda518007d1764826381969"

Digest::SHA256.hexdigest("hello.")
# => "1589999b0ca6ef8814283026a9f166d51c70a910671c3d44049755f07f2eb910"

Digest::SHA256.hexdigest(File.read("/etc/hosts"))
# => một chuỗi 64 ký tự khác
```

**SHA-256** là hàm băm Bitcoin dùng. Nó nhận vào bao nhiêu byte cũng được và luôn trả về 256 bit, tức 32 byte, viết dạng hex là 64 ký tự.

Một hàm băm dùng được cho mật mã phải có 5 tính chất:

| Tính chất | Nghĩa | Thấy ở ví dụ trên |
|---|---|---|
| **Tất định** | Cùng đầu vào luôn ra cùng hash | Chạy lại `"hello"` lúc nào cũng ra `2cf24d…` |
| **Độ dài cố định** | 1 chữ hay 1 GB đều ra 64 ký tự hex | File `/etc/hosts` cũng ra 64 ký tự |
| **Hiệu ứng tuyết lở** | Đổi 1 bit đầu vào, khoảng một nửa số bit đầu ra đổi theo | `hello`, `Hello`, `hello.` cho ba hash không giống nhau chút nào |
| **Một chiều** | Có hash, không tìm ngược ra đầu vào được (trừ khi đoán mò) | Không có hàm `unhash` |
| **Chống trùng** | Gần như không thể tìm hai đầu vào khác nhau có cùng hash | Chưa ai tìm được cặp nào cho SHA-256 |

Con số để cảm nhận "gần như không thể": có 2^256 hash khác nhau, khoảng 10^77, xấp xỉ số nguyên tử trong vũ trụ quan sát được. Thử ngẫu nhiên để tìm hai đầu vào trùng hash cần cỡ 2^128 lần thử. Nếu mọi máy đào Bitcoin trên Trái Đất cộng lại chỉ làm việc này, vẫn cần thời gian dài hơn tuổi vũ trụ rất nhiều lần.

#### Hash dùng vào đâu

Bạn đã dùng hash nhiều lần mà có thể không để ý:

- **Kiểm tra file tải về**: trang tải phần mềm thường ghi kèm SHA-256 của file. Bạn chạy <mark>shasum -a 256 file.iso</mark> và so sánh. Lệch một byte là hash khác hẳn.
- **Git**: mỗi commit được đặt tên bằng hash của nội dung và hash của commit cha. Đó cũng là một chuỗi hash, giống blockchain.
- **Lưu mật khẩu**: hệ thống lưu hash thay vì mật khẩu. Nhưng nên dùng hàm băm chậm có muối (bcrypt, argon2) chứ không dùng SHA-256 trần, vì SHA-256 quá nhanh, kẻ gian đoán được hàng tỷ mật khẩu mỗi giây.

Trong blockchain, hash có ba vai trò:

1. **Định danh**: ID của một giao dịch hay một block chính là hash nội dung của nó. Nội dung đổi thì ID đổi.
2. **Liên kết**: mỗi block chứa hash của block trước (bài 4).
3. **Bằng chứng công việc**: thợ đào thử hàng tỷ lần để tìm một hash bắt đầu bằng nhiều số 0 (bài 5).

Bitcoin dùng SHA-256 hai lần liên tiếp (gọi là double SHA-256). Ethereum dùng **Keccak-256**, một biến thể gần giống SHA3-256 nhưng không hoàn toàn trùng (Ethereum chọn Keccak trước khi chuẩn SHA-3 được chốt với một thay đổi nhỏ về padding). Trong series, phần Ruby dùng SHA-256 vì có sẵn trong thư viện chuẩn.

#### Băm nhiều thứ một lúc: cây Merkle

Một block Bitcoin chứa vài nghìn giao dịch. Ta muốn một hash duy nhất đại diện cho tất cả, để đưa vào phần đầu (header) của block. Cách đơn giản là nối mọi giao dịch lại rồi băm một lần. Nhưng cách đó có một nhược điểm: muốn chứng minh "giao dịch X nằm trong block này", bạn phải đưa ra **toàn bộ** giao dịch để người kia băm lại.

**Cây Merkle** (Merkle tree, đặt theo tên Ralph Merkle) giải quyết việc này:

1. Băm từng giao dịch, được các **lá**.
2. Ghép từng cặp lá kề nhau, băm lại, được tầng trên.
3. Lặp lại cho tới khi chỉ còn một hash: **gốc Merkle** (Merkle root).
4. Tầng nào có số phần tử lẻ thì nhân đôi phần tử cuối (cách Bitcoin làm).

![Cây Merkle 4 giao dịch: lá, tầng giữa, gốc, và đường bằng chứng cho giao dịch C]({{ site.baseurl }}/assets/images/post_342/merkle-tree.svg)

Muốn chứng minh giao dịch C nằm trong cây, chỉ cần đưa ra **các hash anh em** trên đường từ C lên gốc: hash D, rồi hash AB. Người kiểm tra tự tính `hash(C)`, ghép với D, ghép với AB, so với gốc. Khớp là C chắc chắn nằm trong cây, vì không ai tạo được hash giả khớp với gốc (tính chất chống trùng).

Bằng chứng này chỉ có **log₂(n)** hash. Block có 4.000 giao dịch thì bằng chứng có 12 hash, khoảng 400 byte, thay vì vài MB. Đó là cách ví Bitcoin trên điện thoại kiểm tra giao dịch của mình mà không cần tải cả blockchain (gọi là SPV, simplified payment verification, có từ bài báo gốc của Bitcoin).

#### Viết cây Merkle bằng Ruby

Tạo file `merkle.rb` trong thư mục `minichain`:

```ruby
require "digest"

module Merkle
  def self.hash(data) = Digest::SHA256.hexdigest(data)

  # Gốc Merkle của một danh sách hash (chuỗi hex)
  def self.root(leaves)
    return hash("") if leaves.empty?

    level = leaves
    level = next_level(level) while level.size > 1
    level.first
  end

  # Ghép từng cặp; số lẻ thì nhân đôi phần tử cuối
  def self.next_level(level)
    level = level + [level.last] if level.size.odd?
    level.each_slice(2).map { |left, right| hash(left + right) }
  end

  # Bằng chứng: danh sách [hash anh em, bên trái hay phải] từ lá lên gốc
  def self.proof(leaves, index)
    path = []
    level = leaves
    while level.size > 1
      level = level + [level.last] if level.size.odd?
      sibling = index.even? ? index + 1 : index - 1
      path << [level[sibling], index.even? ? :right : :left]
      level = next_level(level)
      index /= 2
    end
    path
  end

  def self.verify(leaf, path, root)
    computed = path.reduce(leaf) do |acc, (sibling, side)|
      side == :right ? hash(acc + sibling) : hash(sibling + acc)
    end
    computed == root
  end
end
```

Vài điểm đáng chú ý:

- `next_level` dùng `level + [level.last]` thay vì `level << level.last` để không sửa mảng của người gọi.
- Trong `proof`, nếu ta đang ở vị trí chẵn thì anh em nằm **bên phải**, vị trí lẻ thì anh em nằm **bên trái**. Thứ tự ghép quan trọng: `hash(a + b)` khác `hash(b + a)`.
- `verify` chỉ cần lá, bằng chứng và gốc. Nó không cần biết các giao dịch khác.

Thử với file `merkle_demo.rb`:

```ruby
require_relative "merkle"

txs = ["An gửi Bình 10", "Bình gửi Chi 3", "Chi gửi Dũng 7", "Dũng gửi An 1"]
leaves = txs.map { Merkle.hash(_1) }
root = Merkle.root(leaves)
puts "gốc Merkle: #{root}"

proof = Merkle.proof(leaves, 2)
proof.each { |hash, side| puts "  #{side.to_s.ljust(5)} #{hash[0, 16]}…" }
puts Merkle.verify(Merkle.hash("Chi gửi Dũng 7"), proof, root)
puts Merkle.verify(Merkle.hash("Chi gửi Dũng 700"), proof, root)
```

```bash
ruby merkle_demo.rb
```
```
gốc Merkle: 42b554e2cf1531a51726944aeaa7907ed92e970e6526b87bf402e07ea56ec832
  right 7f146be2bac3a74b…
  left  f6de4938611d0fd4…
true
false
```

Bằng chứng cho giao dịch thứ 3 ("Chi gửi Dũng 7") gồm hai hash: hash của giao dịch D nằm bên phải, rồi hash của cặp AB nằm bên trái, đúng như hình. Sửa số tiền thành 700 thì kiểm tra thất bại.

Bạn chạy sẽ ra đúng các hash này, vì hàm băm là tất định. Đây cũng là một cách hay để kiểm tra code của mình: hai người cài đặt độc lập phải ra cùng gốc Merkle.

#### Một lỗ hổng nổi tiếng của cây Merkle

Quy tắc "nhân đôi phần tử cuối" có một hệ quả lạ: danh sách `[A, B, C]` và `[A, B, C, C]` cho **cùng gốc Merkle**. Năm 2012, Bitcoin phát hiện lỗ hổng CVE-2012-2459 từ chính điểm này: kẻ gian có thể gửi một block có giao dịch bị lặp, cùng hash với block hợp lệ, khiến node đánh dấu nhầm block hợp lệ là hỏng. Bitcoin vá bằng cách từ chối block có giao dịch trùng nhau.

Bài học: các cấu trúc mật mã thường đúng về mặt toán nhưng có kẽ hở ở các trường hợp biên. Blockchain mini của chúng ta sẽ tránh lỗi này vì giao dịch có `nonce` (bài 6), hai giao dịch không thể giống hệt nhau trong cùng một block.

#### Tóm tắt

- Hàm băm biến dữ liệu bất kỳ thành chuỗi cố định, tất định, một chiều, đổi chút đầu vào là đổi hẳn đầu ra.
- Blockchain dùng hash để định danh, để nối block, và cho Proof of Work.
- Cây Merkle gom nhiều hash thành một gốc, và cho phép chứng minh một phần tử thuộc cây chỉ với log₂(n) hash.
- File `merkle.rb` sẽ được dùng lại ở bài 4 để tính gốc Merkle cho từng block.

Bài tiếp theo: làm sao chứng minh **chính bạn** là người gửi một giao dịch, khi không có ngân hàng nào xác minh danh tính? Câu trả lời là **chữ ký số**.
