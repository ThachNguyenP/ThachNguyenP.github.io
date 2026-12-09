---
layout: post
title:  "348. Blockchain từ khái niệm tới thực hành (Bài 8: Proof of Stake và các cơ chế đồng thuận khác)."
date:   2026-12-06 14:07:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ruby]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Bài 7 cho thấy điểm mạnh và điểm yếu của Proof of Work cùng lúc: ba node tự thống nhất mà không cần ai làm trọng tài, nhưng CPU chạy hết công suất và nhiều block bị vứt bỏ. Bài này xem các cách khác để đạt đồng thuận: **Proof of Stake** mà Ethereum đang dùng, họ **BFT** cho xác nhận tức thì, và các cơ chế dành cho blockchain có cấp phép. Bài này thiên về khái niệm, kèm một mô phỏng nhỏ bằng Ruby.

#### Đồng thuận giải quyết bài toán gì

Mọi cơ chế đồng thuận đều trả lời hai câu hỏi:

1. **Ai được tạo block tiếp theo?**
2. **Khi nào một block được coi là chắc chắn** (không bị đảo ngược)?

Và tất cả đều phải chống được **tấn công Sybil**: trên mạng công khai, một người tạo được một triệu node giả không tốn gì. Nếu "mỗi node một phiếu", kẻ đó thắng mọi cuộc bỏ phiếu. Phải có một **nguồn lực khan hiếm** quyết định quyền biểu quyết:

- PoW: quyền tỉ lệ với **sức tính toán** (phần cứng và điện).
- PoS: quyền tỉ lệ với **số tiền đặt cọc**.
- Blockchain có cấp phép: quyền thuộc về **danh sách tổ chức đã biết** danh tính.

#### Proof of Stake: đặt cọc thay vì đốt điện

Ý tưởng của PoS: thay vì chứng minh đã đốt điện, validator **khóa một khoản tiền** của chính chain đó làm tiền cọc. Validator được chọn để đề xuất block với xác suất tỉ lệ với tiền cọc. Làm đúng thì được thưởng, gian lận thì bị **phạt cắt cọc** (slashing).

So sánh với PoW:

| | Proof of Work | Proof of Stake |
|---|---|---|
| Chi phí tham gia | Mua máy đào, trả tiền điện liên tục | Khóa tiền cọc |
| Chi phí tấn công | Mua/thuê hơn 50% sức đào | Mua hơn 1/3 hoặc 2/3 tổng tiền cọc (tùy kiểu tấn công) |
| Hình phạt khi gian lận | Mất tiền điện cho block bị bỏ | Bị đốt một phần hoặc toàn bộ tiền cọc |
| Điện năng | Rất lớn | Như chạy một server bình thường |
| Chốt block | Xác suất, chờ thêm xác nhận | Có thời điểm chốt chắc chắn (finality) |

Điểm hay nhất của slashing: trong PoW, kẻ tấn công thất bại vẫn giữ máy đào để thử lại. Trong PoS, kẻ tấn công bị phát hiện **mất luôn vốn** dùng để tấn công.

#### Ethereum chạy PoS thế nào

Ngày 15/9/2022, Ethereum chuyển từ PoW sang PoS trong sự kiện gọi là **The Merge**, giảm điện năng tiêu thụ khoảng 99,95%. Cách nó vận hành hiện nay:

- **Validator** gửi tối thiểu **32 ETH** vào contract đặt cọc và chạy phần mềm validator. Từ bản nâng cấp Pectra (5/2025), một validator có thể giữ tới 2048 ETH, nhưng mức tối thiểu vẫn là 32. Ethereum hiện có hơn một triệu validator.
- Thời gian chia thành **slot** 12 giây. Mỗi slot, một validator được chọn ngẫu nhiên (có trọng số theo tiền cọc) để **đề xuất** block.
- 32 slot gom thành một **epoch** (6,4 phút). Trong mỗi epoch, mọi validator được chia vào các ủy ban và **bỏ phiếu** (attest) cho block họ thấy là đỉnh chuỗi đúng.
- Sự ngẫu nhiên đến từ **RANDAO**: mỗi người đề xuất góp một giá trị ngẫu nhiên đã ký, trộn với nhau. Không ai biết trước quá xa ai sẽ được chọn.
- **Finality** (chốt): khi một epoch nhận được phiếu của hơn 2/3 tổng tiền cọc qua hai vòng, các block trong đó được coi là **đã chốt**. Thường mất khoảng 2 epoch, tức **khoảng 13 phút**. Muốn đảo ngược block đã chốt, ít nhất 1/3 tổng tiền cọc phải ký những phiếu mâu thuẫn và sẽ bị slashing, tức hàng chục tỷ USD bị đốt.

Validator bị slashing khi ký hai block khác nhau cho cùng một slot, hoặc bỏ hai phiếu mâu thuẫn nhau. Validator chỉ đơn giản là offline thì bị trừ một khoản nhỏ, không bị slashing.

Với developer, điều cần nhớ: trên Ethereum có ba mức "chắc chắn" của một block, thư viện JavaScript như viem cho bạn chọn khi đọc dữ liệu (bài 13):

| Mức | Ý nghĩa | Độ trễ |
|---|---|---|
| `latest` | Block mới nhất node thấy, có thể bị reorg | 0 |
| `safe` | Được đa số validator bỏ phiếu, rất khó reorg | Vài phút |
| `finalized` | Đã chốt, đảo ngược đồng nghĩa với việc đốt 1/3 tiền cọc | Khoảng 13 phút |

Hệ thống thanh toán xử lý số tiền lớn nên chờ `finalized`.

#### Mô phỏng chọn validator theo tiền cọc

Phần "chọn ngẫu nhiên có trọng số" nghe phức tạp nhưng cốt lõi rất ngắn. File `pos_sim.rb`:

```ruby
require "digest"

validators = { "An" => 32, "Bình" => 64, "Chi" => 160, "Dũng" => 256 }
total = validators.values.sum

# Chọn người đề xuất block cho mỗi slot, tỉ lệ thuận với số tiền đặt cọc.
# Hạt giống ngẫu nhiên lấy từ hash, ai cũng tính ra cùng kết quả.
def proposer(validators, total, seed)
  ticket = Digest::SHA256.hexdigest(seed).to_i(16) % total
  validators.each do |name, stake|
    return name if ticket < stake
    ticket -= stake
  end
end

seed = "genesis"
counts = Hash.new(0)
10_000.times do |slot|
  seed = Digest::SHA256.hexdigest("#{seed}|#{slot}")
  counts[proposer(validators, total, seed)] += 1
end

validators.each do |name, stake|
  puts format("%-5s cọc %3d  kỳ vọng %5.1f%%  thực tế %5.1f%%",
              name, stake, stake * 100.0 / total, counts[name] / 100.0)
end
```

```bash
ruby pos_sim.rb
```
```
An    cọc  32  kỳ vọng   6.2%  thực tế   6.6%
Bình  cọc  64  kỳ vọng  12.5%  thực tế  12.4%
Chi   cọc 160  kỳ vọng  31.2%  thực tế  31.2%
Dũng  cọc 256  kỳ vọng  50.0%  thực tế  49.8%
```

Hình dung tổng tiền cọc 512 là một đoạn thẳng chia thành các khúc dài 32, 64, 160, 256. Mỗi slot rút một "vé" ngẫu nhiên từ 0 tới 511, vé rơi vào khúc của ai thì người đó đề xuất block. Sau 10.000 slot, tỉ lệ thực tế rất sát tỉ lệ tiền cọc.

Điểm then chốt là `seed`: nó được tính tất định từ dữ liệu trên chuỗi, nên mọi node tự tính ra cùng một người đề xuất, không cần hỏi ai. Nhưng nếu seed quá dễ đoán, validator có thể thao túng để được chọn nhiều hơn. Thiết kế nguồn ngẫu nhiên khó đoán mà vẫn tất định là một trong những phần khó nhất của PoS, và RANDAO của Ethereum chấp nhận một chút thao túng có giới hạn (người đề xuất cuối có thể chọn không công bố block để đổi kết quả, đổi lại mất phần thưởng).

#### Các vấn đề riêng của PoS

PoS không miễn phí về độ phức tạp:

- **Nothing at stake**: trong PoW, đào trên hai nhánh cùng lúc tốn gấp đôi điện. Trong PoS, ký cho cả hai nhánh gần như không tốn gì. Slashing giải quyết việc này: ký hai thứ mâu thuẫn là mất cọc.
- **Tấn công tầm xa** (long-range attack): validator cũ đã rút cọc từ lâu, không còn gì để mất, có thể dùng khóa cũ tạo một lịch sử thay thế từ rất xa trong quá khứ. Node mới tham gia mạng không phân biệt được. Giải pháp là **weak subjectivity**: node mới đồng bộ từ một checkpoint gần đây lấy từ nguồn đáng tin (nhiều nguồn khác nhau), thay vì từ genesis.
- **Tập trung vào dịch vụ staking**: nhiều người không tự chạy validator mà gửi ETH cho sàn hoặc các giao thức staking. Vài nhà cung cấp lớn nắm tỉ lệ đáng kể tổng tiền cọc.

#### Họ BFT: chốt ngay lập tức

Bài toán đồng thuận khi có thành viên gian lận được nghiên cứu từ năm 1982 dưới tên **Bài toán các vị tướng Byzantine**: các vị tướng bao vây một thành phải thống nhất cùng tấn công hay cùng rút lui, chỉ liên lạc qua người đưa tin, và có vài vị tướng là phản đồ cố tình gửi tin sai. Thuật toán chịu được kẻ phản bội gọi là **BFT** (Byzantine Fault Tolerant). Kết quả lý thuyết quan trọng: với `n` thành viên, hệ thống chịu được tối đa `f` kẻ gian khi `n ≥ 3f + 1`, tức dưới 1/3.

Các thuật toán BFT hiện đại (PBFT, Tendermint/CometBFT, HotStuff) hoạt động theo vòng:

1. Một validator được chọn làm người đề xuất, gửi block.
2. Các validator bỏ phiếu **lần 1** (prevote). Nếu thấy hơn 2/3 đồng ý, bỏ phiếu **lần 2** (precommit).
3. Hơn 2/3 precommit: block **chốt ngay**, không bao giờ đảo ngược.
4. Người đề xuất offline hoặc gian lận: hết thời gian chờ, chuyển sang người đề xuất khác.

Ưu điểm: chốt trong vài giây, không có fork. Nhược điểm: mỗi vòng mọi validator phải nhắn tin cho mọi validator khác, nên số validator bị giới hạn (vài chục tới vài trăm). Và nếu hơn 1/3 validator offline, chain **dừng lại** thay vì chạy tiếp như PoW. Các chain trong hệ sinh thái Cosmos dùng CometBFT.

Ethereum nằm giữa: chain luôn chạy tiếp (như PoW) ngay cả khi nhiều validator offline, còn finality kiểu BFT được "gắn thêm" lên trên, chốt sau mỗi vài epoch.

#### Blockchain có cấp phép: PoA và Raft

Khi mọi bên tham gia đều đã biết danh tính (một liên minh ngân hàng, các công ty trong một chuỗi cung ứng), không cần chống Sybil bằng tiền hay điện:

- **Proof of Authority (PoA)**: danh sách validator cố định, thường là các tổ chức thành viên. Ai gian lận thì bị loại khỏi danh sách và chịu trách nhiệm pháp lý ngoài đời. Nhiều mạng thử nghiệm và chain doanh nghiệp tương thích Ethereum dùng PoA.
- **Raft**: thuật toán đồng thuận kinh điển của hệ phân tán (etcd, Consul dùng Raft). Nó chỉ chịu được node **sập**, không chịu được node **nói dối**. Hyperledger Fabric dùng Raft cho dịch vụ sắp xếp thứ tự giao dịch, vì giả định các tổ chức vận hành dịch vụ đó là trung thực.

Đến đây, khoảng cách giữa "blockchain có cấp phép" và "database phân tán" khá mỏng. Đó không phải điều xấu, chỉ là cần gọi đúng tên để chọn đúng công cụ.

#### Bảng so sánh

| | PoW (Bitcoin) | PoS (Ethereum) | BFT (CometBFT) | PoA / Raft |
|---|---|---|---|---|
| Ai tham gia | Ai cũng được | Ai có đủ tiền cọc | Tập validator giới hạn | Tổ chức được cấp phép |
| Chống Sybil bằng | Sức tính toán | Tiền cọc | Tiền cọc | Danh tính |
| Chịu được | Dưới 50% sức đào gian lận | Dưới 1/3 cọc (finality) | Dưới 1/3 validator | PoA: tùy thiết kế, Raft: chỉ node sập |
| Chốt block | Xác suất, chờ xác nhận | Khoảng 13 phút | Vài giây | Gần như tức thì |
| Khi nhiều node offline | Chạy chậm lại, độ khó tự giảm | Chạy tiếp, ngừng chốt | Dừng | Raft dừng khi mất đa số |
| Điện năng | Rất lớn | Thấp | Thấp | Thấp |

Không có lựa chọn "tốt nhất". Mỗi cơ chế là một cách đánh đổi giữa mức độ mở, tốc độ, và giả định về số kẻ gian.

#### Tóm tắt

- Đồng thuận phải trả lời "ai tạo block" và "khi nào block là chắc chắn", đồng thời chống tấn công Sybil bằng một nguồn lực khan hiếm.
- PoS thay điện năng bằng tiền cọc, có slashing để phạt gian lận. Ethereum dùng PoS từ 9/2022: slot 12 giây, chốt sau khoảng 13 phút.
- BFT chốt tức thì nhưng giới hạn số validator và dừng khi mất hơn 1/3.
- Blockchain có cấp phép dùng PoA hay Raft, nhanh và rẻ, đổi lại phải tin các tổ chức tham gia.

Phần 1 kết thúc ở đây. Bạn đã tự tay xây mọi mảnh ghép cốt lõi. Phần 2 chuyển sang **Ethereum**, nơi blockchain không chỉ ghi số dư mà còn **chạy chương trình**.
