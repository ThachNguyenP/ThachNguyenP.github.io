---
layout: post
title:  "341. Blockchain từ khái niệm tới thực hành (Bài 1: Blockchain là gì và giải quyết vấn đề gì)."
date:   2026-12-06 14:00:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Nhắc tới blockchain, nhiều người nghĩ ngay tới giá Bitcoin. Series này không bàn chuyện giá. Nó dành cho developer muốn hiểu **blockchain chạy như thế nào ở bên trong**, tự tay xây một blockchain nhỏ để thấy từng mảnh ghép, rồi viết smart contract và ứng dụng thật trên Ethereum.

Lộ trình 15 bài, chia ba phần:

| Bài | Chủ đề | Bạn làm được gì |
|---|---|---|
| 1 | Mở đầu | Hiểu blockchain giải quyết vấn đề gì, khi nào không nên dùng |
| 2 | Hàm băm và cây Merkle | Lấy "dấu vân tay" dữ liệu, chứng minh một giao dịch nằm trong block |
| 3 | Khóa, chữ ký số, địa chỉ ví | Tạo ví, ký và kiểm tra chữ ký bằng Ruby |
| 4 | Block và chuỗi | Nối block bằng hash, phát hiện dữ liệu bị sửa |
| 5 | Proof of Work | Đào block, điều chỉnh độ khó |
| 6 | Giao dịch | Chuyển tiền có chữ ký, mempool, phí, chống tiêu hai lần |
| 7 | Mạng P2P và đồng thuận | Chạy 3 node, xử lý fork bằng quy tắc chuỗi nặng nhất |
| 8 | Proof of Stake và các cơ chế khác | So sánh PoW, PoS, BFT, PoA |
| 9 | Ethereum và EVM | Hiểu tài khoản, gas, vòng đời giao dịch, dùng `cast` |
| 10 | Solidity cơ bản | Viết, test và deploy contract đầu tiên bằng Foundry |
| 11 | Token ERC-20 và NFT ERC-721 | Tạo token và vé sự kiện dạng NFT |
| 12 | Bảo mật smart contract | Tự tấn công reentrancy, rồi vá |
| 13 | Kết nối ứng dụng | Đọc, ghi, theo dõi contract bằng JavaScript (viem) |
| 14 | Dự án: gây quỹ cộng đồng | Contract + test + deploy + trang web có ví |
| 15 | Blockchain ngoài đời thực | Layer 2, cầu nối, oracle, các ứng dụng và cách chọn |

![Bản đồ series: ba phần Tự xây blockchain, Ethereum và smart contract, Thực tế]({{ site.baseurl }}/assets/images/post_341/ban-do-series.svg)

**Phần 1 (bài 2–8)** dùng Ruby, chỉ thư viện có sẵn, không cài gem nào. Ruby đọc gần như văn xuôi nên dễ thấy ý tưởng, kể cả khi bạn quen ngôn ngữ khác. Hết phần 1, bạn có một blockchain nhỏ chừng 400 dòng code: có ví, chữ ký, giao dịch, đào block và 3 node nói chuyện với nhau qua mạng.

**Phần 2 (bài 9–14)** chuyển sang Ethereum, nơi hầu hết ứng dụng blockchain ngày nay đang chạy: Solidity cho smart contract, Foundry để test và deploy, JavaScript với thư viện viem cho phía ứng dụng.

**Bài 15** nhìn ra ngoài: blockchain đang được dùng vào việc gì, các vấn đề còn tồn tại, và một danh sách câu hỏi giúp bạn quyết định dự án của mình có cần blockchain hay không.

Bạn cần biết lập trình ở mức cơ bản và dùng được terminal. Mọi thứ khác sẽ được giải thích khi cần.

> Series nói về công nghệ. Không có phần nào là lời khuyên đầu tư. Mọi ví dụ dùng mạng thử nghiệm và tiền giả.

#### Vấn đề: ai giữ sổ cái?

Mọi hệ thống tiền tệ đều xoay quanh một **sổ cái** (ledger): ghi ai có bao nhiêu, ai chuyển cho ai. Khi bạn chuyển khoản 500 nghìn cho bạn bè, không có tờ tiền nào bay đi cả. Ngân hàng chỉ sửa hai dòng trong cơ sở dữ liệu: trừ tài khoản bạn, cộng tài khoản người nhận.

Cách này chạy tốt vì **mọi người tin ngân hàng**: tin họ ghi đúng, không tự ý sửa, không để hacker sửa, và vẫn còn hoạt động vào ngày mai.

Giờ thử nghĩ cách làm tiền số **không cần ngân hàng**. Vấn đề đầu tiên gặp ngay: dữ liệu số copy được. Nếu "đồng tiền" chỉ là một file, tôi gửi file cho bạn nhưng vẫn giữ bản sao và gửi tiếp cho người khác. Đây là bài toán **tiêu hai lần** (double spending). Tiền giấy không có vấn đề này vì tờ tiền đã nằm trong túi bạn thì không còn trong túi tôi.

Muốn chống tiêu hai lần, phải có một nơi ghi lại **thứ tự** các giao dịch, để khi tôi tiêu cùng một đồng hai lần thì giao dịch thứ hai bị từ chối. Từ trước tới giờ, "nơi" đó luôn là một bên trung gian: ngân hàng, Visa, ví điện tử.

Năm 2008, một người (hoặc nhóm) ký tên **Satoshi Nakamoto** công bố bài báo [Bitcoin: A Peer-to-Peer Electronic Cash System](https://bitcoin.org/bitcoin.pdf), đưa ra cách để **hàng nghìn máy tính không quen biết nhau cùng giữ một sổ cái**, cùng đồng ý về thứ tự giao dịch, mà không cần ai làm trọng tài. Mạng Bitcoin chạy từ tháng 1/2009. Cấu trúc dữ liệu bên dưới nó về sau được gọi là **blockchain**.

#### Hình dung bằng sổ quỹ lớp

Lớp bạn có quỹ chung. Thay vì để lớp trưởng giữ sổ (và cả lớp phải tin lớp trưởng), cả lớp làm thế này:

1. **Ai cũng giữ một bản sổ giống hệt nhau.** Không có "bản gốc".
2. **Mỗi khoản thu chi phải có chữ ký của người chi tiền.** Không ai ghi khống được khoản chi của người khác.
3. **Các khoản được ghi theo từng trang.** Cuối mỗi trang, người ta ghi một "dấu vân tay" tóm tắt nội dung trang đó, và trang sau bắt đầu bằng dấu vân tay của trang trước. Sửa một chữ ở trang 3 thì dấu vân tay trang 3 đổi, khớp sai với trang 4, ai cũng thấy.
4. **Ai được viết trang tiếp theo?** Người đầu tiên giải xong một câu đố rất tốn công. Muốn viết lại lịch sử, bạn phải giải lại câu đố cho trang đó và mọi trang sau, nhanh hơn cả lớp cộng lại.

Bốn ý này chính là bốn mảnh ghép của blockchain, và cũng là nội dung các bài 2 tới 7:

| Ý trong ví dụ | Tên kỹ thuật | Bài |
|---|---|---|
| Dấu vân tay của trang | Hàm băm (hash), cây Merkle | 2 |
| Chữ ký người chi tiền | Mật mã khóa công khai, chữ ký số | 3 |
| Trang nối vào trang trước | Block và chuỗi block | 4 |
| Câu đố tốn công | Proof of Work | 5 |
| Các khoản thu chi | Giao dịch | 6 |
| Mọi người giữ bản sao, thống nhất bản nào đúng | Mạng ngang hàng (P2P), đồng thuận | 7 |

#### Blockchain là gì, nói chính xác hơn

**Blockchain** là một sổ cái:

- **Phân tán**: nhiều máy (gọi là **node**) cùng giữ bản sao đầy đủ.
- **Chỉ ghi thêm** (append-only): dữ liệu được gom thành **block**, mỗi block chứa hash của block trước, nên sửa dữ liệu cũ sẽ bị phát hiện ngay.
- **Có cơ chế đồng thuận**: một luật chơi để các node không tin nhau vẫn thống nhất được block nào là tiếp theo.

Một vài thuật ngữ sẽ gặp suốt series:

| Thuật ngữ | Nghĩa |
|---|---|
| **Node** | Một máy chạy phần mềm blockchain, giữ bản sao sổ cái và kiểm tra mọi thứ nó nhận |
| **Giao dịch** (transaction, tx) | Một thay đổi được ký bởi chủ tài khoản: chuyển tiền, gọi smart contract |
| **Block** | Một nhóm giao dịch được ghi cùng lúc, kèm hash của block trước |
| **Ví** (wallet) | Phần mềm giữ khóa bí mật của bạn và dùng nó để ký giao dịch. Ví không chứa tiền, sổ cái mới chứa |
| **Địa chỉ** (address) | "Số tài khoản", được tính ra từ khóa công khai |
| **Thợ đào / validator** | Node được quyền tạo block mới, nhận thưởng cho việc đó |
| **Mainnet / testnet** | Mạng thật (tiền thật) / mạng thử nghiệm (tiền không có giá trị) |
| **Token** | Một loại tài sản được tạo ra bên trên blockchain, ví dụ USDT là token trên Ethereum và nhiều chain khác |
| **Smart contract** | Chương trình chạy trên blockchain, ai cũng gọi được, không ai sửa được sau khi deploy |
| **Gas** | Phí trả cho việc thực thi giao dịch trên Ethereum |

#### Bitcoin và Ethereum

Hai blockchain bạn sẽ nghe nhiều nhất, và cũng là hai hướng thiết kế khác nhau:

| | Bitcoin | Ethereum |
|---|---|---|
| Ra đời | 2009 | 2015 |
| Mục tiêu | Tiền điện tử ngang hàng | "Máy tính toàn cầu" chạy smart contract |
| Đồng thuận | Proof of Work | Proof of Stake (từ 9/2022, sự kiện "The Merge") |
| Thời gian một block | Khoảng 10 phút | 12 giây |
| Mô hình số dư | UTXO (như tờ tiền lẻ) | Tài khoản (như số dư ngân hàng) |
| Lập trình | Script rất hạn chế | Solidity, máy ảo EVM |

Bài 2–7 xây một blockchain gần với Bitcoin (Proof of Work) nhưng dùng mô hình tài khoản như Ethereum cho dễ hiểu. Bài 8 so sánh hai cách đồng thuận. Từ bài 9 trở đi là Ethereum.

Ngoài ra còn hàng trăm chain khác (Solana, BNB Chain, các Layer 2 như Arbitrum, Base…). Phần lớn chain cho smart contract hiện nay tương thích EVM, nên những gì bạn học ở phần 2 dùng được trên hầu hết chúng.

#### Ba loại blockchain

- **Công khai** (public, permissionless): ai cũng chạy node được, ai cũng gửi giao dịch được. Bitcoin, Ethereum.
- **Liên minh** (consortium, permissioned): chỉ một nhóm tổ chức đã biết danh tính được chạy node. Ví dụ một nhóm ngân hàng cùng chia sẻ sổ cái thanh toán liên ngân hàng, dùng nền tảng như Hyperledger Fabric.
- **Riêng tư** (private): một tổ chức giữ toàn bộ node. Nhiều người cho rằng loại này gần như không khác một database có log kiểm toán.

Càng đi về phía "riêng tư", hệ thống càng nhanh và rẻ, nhưng càng phải tin vào những bên đang giữ node.

#### Cái giá phải trả

Blockchain công khai đổi lấy sự "không cần tin ai" bằng những thứ đắt đỏ:

- **Chậm.** Ethereum xử lý vài chục giao dịch mỗi giây trên lớp chính, Bitcoin khoảng 7. Visa xử lý hàng nghìn.
- **Tốn kém.** Mỗi thao tác phải được hàng nghìn node chạy lại. Lưu 1 KB dữ liệu trên Ethereum đắt hơn lưu trên S3 hàng triệu lần.
- **Công khai.** Mọi giao dịch, mọi số dư ai cũng xem được. Địa chỉ không ghi tên bạn, nhưng một khi địa chỉ bị gắn với danh tính thì toàn bộ lịch sử lộ ra.
- **Không sửa được.** Chuyển nhầm địa chỉ là mất. Smart contract có lỗi thì không vá kiểu "deploy lại" như web được.
- **Tự chịu trách nhiệm.** Mất khóa bí mật là mất tiền, không có nút "quên mật khẩu".

#### Khi nào **không** cần blockchain

Đây là phần quan trọng nhất của bài. Rất nhiều dự án "blockchain" thực ra chỉ cần một database. Trước khi chọn blockchain, trả lời 4 câu hỏi:

1. **Có nhiều bên cùng cần ghi dữ liệu không?** Nếu chỉ một công ty ghi, dùng database.
2. **Các bên có tin nhau, hoặc cùng tin một bên thứ ba không?** Nếu có (ví dụ cùng tin một công ty kiểm toán vận hành hệ thống), dùng database do bên đó giữ.
3. **Có cần lịch sử không thể sửa, ai cũng kiểm tra được không?** Nếu không, dùng database.
4. **Luật chơi có cần chạy tự động, không ai can thiệp được không?** Nếu ai đó vẫn phải được quyền đảo ngược giao dịch (như hoàn tiền thẻ tín dụng), blockchain công khai sẽ gây khó.

Chỉ khi câu trả lời nghiêng về "nhiều bên, không tin nhau, cần lịch sử minh bạch và luật chạy tự động", blockchain mới đáng giá phần chi phí của nó. Bài 15 sẽ quay lại câu hỏi này với các ví dụ cụ thể.

#### Chuẩn bị cho phần 1

Phần 1 cần **Ruby 3.3 trở lên**:

```bash
ruby -v
```
```
ruby 3.4.13 (2026-11-19 revision 48857d6f2e) +PRISM [arm64-darwin25]
```

Chưa có Ruby thì cài bằng trình quản lý phiên bản như `mise` hoặc `rbenv`, hoặc trên Ubuntu là <mark>sudo apt install ruby-full</mark>. Kiểm tra Ruby có kèm OpenSSL hỗ trợ đường cong `secp256k1` (đường cong Bitcoin và Ethereum dùng, bài 3 sẽ giải thích):

```bash
ruby -ropenssl -e 'puts OpenSSL::PKey::EC.builtin_curves.map(&:first).include?("secp256k1")'
```
```
true
```

Tạo thư mục cho dự án, mọi file của phần 1 sẽ nằm ở đây:

```bash
mkdir minichain && cd minichain
```

Phần 2 cần Node.js 20+ và Foundry, bài 9 sẽ hướng dẫn cài.

#### Tóm tắt

- Blockchain giải bài toán: nhiều bên không tin nhau cùng giữ một sổ cái và thống nhất thứ tự giao dịch, không cần trung gian.
- Nó ghép bốn ý: hash để phát hiện sửa đổi, chữ ký số để chứng minh quyền, chuỗi block để giữ thứ tự, đồng thuận để thống nhất bản nào đúng.
- Đổi lại, nó chậm, đắt, công khai và không sửa được. Đa số bài toán vẫn nên dùng database.

Bài tiếp theo bắt đầu với mảnh ghép nền tảng nhất: **hàm băm**, thứ tạo ra "dấu vân tay" cho dữ liệu.
