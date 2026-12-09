---
layout: post
title:  "349. Blockchain từ khái niệm tới thực hành (Bài 9: Ethereum, EVM và gas)."
date:   2026-12-06 14:08:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ethereum]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Blockchain mini ở phần 1 chỉ biết làm một việc: chuyển tiền. Muốn thêm tính năng (ví dụ "khóa tiền tới ngày X" hay "cần 2 trên 3 người ký"), ta phải sửa code của **mọi node** và bắt cả mạng nâng cấp. Ethereum ra đời năm 2015 với một ý tưởng khác: đưa vào blockchain một **máy ảo**, để ai cũng triển khai được chương trình của riêng mình mà không cần ai cho phép. Chương trình đó gọi là **smart contract**.

Bài này giải thích những khái niệm phải nắm trước khi viết dòng Solidity đầu tiên: tài khoản, giao dịch, gas, EVM, ABI. Cuối bài, ta cài Foundry và thao tác với một blockchain Ethereum chạy trên máy mình.

#### Ethereum là một cỗ máy trạng thái

Nhớ lại bài 6: trạng thái là kết quả của việc chạy lại mọi giao dịch từ genesis. Ethereum giữ nguyên ý tưởng đó, chỉ mở rộng **trạng thái** và **luật chuyển trạng thái**:

- Trạng thái không chỉ là bảng số dư, mà gồm **mọi tài khoản**, mỗi tài khoản có thể kèm code và dữ liệu riêng.
- Luật chuyển trạng thái không chỉ là "trừ người gửi, cộng người nhận", mà là "**chạy code** của tài khoản nhận với dữ liệu đi kèm giao dịch".

Mọi node chạy cùng code với cùng đầu vào, nên ra cùng kết quả. Ethereum vì thế giống một chiếc máy tính duy nhất, chạy chậm, đắt, nhưng không ai tắt được và ai cũng kiểm tra được.

#### Hai loại tài khoản

| | Tài khoản ngoài (EOA) | Tài khoản contract |
|---|---|---|
| Điều khiển bởi | Khóa bí mật (người dùng, ví) | Code của chính nó |
| Có code | Không | Có, không sửa được sau khi deploy |
| Khởi tạo giao dịch | Được | Không, chỉ phản ứng khi được gọi |
| Địa chỉ | Tính từ khóa công khai (bài 3) | Tính từ địa chỉ người deploy và nonce của họ |

Mọi tài khoản đều có 4 trường: `nonce`, `balance` (số dư ETH, đơn vị wei), `codeHash` (hash của code, rỗng với EOA), `storageRoot` (gốc Merkle của dữ liệu lưu trữ, rỗng với EOA).

Điểm quan trọng: **contract không tự chạy**. Không có cron, không có vòng lặp nền. Mọi hành động trên Ethereum đều bắt đầu từ một EOA ký giao dịch. Contract A có thể gọi contract B, B gọi C, nhưng gốc của chuỗi gọi luôn là một người dùng. Nếu bạn cần "tự động trả lãi mỗi ngày", phải có ai đó (một bot, một dịch vụ) gửi giao dịch mỗi ngày.

#### Giao dịch Ethereum

Một giao dịch Ethereum hiện đại (kiểu 2, theo EIP-1559) có các trường:

| Trường | Ý nghĩa |
|---|---|
| `chainId` | Mạng nào (1 là mainnet, 11155111 là Sepolia, 31337 là mạng local). Chống phát lại giao dịch sang mạng khác |
| `nonce` | Số thứ tự giao dịch của người gửi (như bài 6) |
| `to` | Địa chỉ nhận. Để trống nghĩa là **deploy contract mới** |
| `value` | Số wei gửi kèm |
| `data` | Dữ liệu gửi kèm. Gọi contract thì đây là tên hàm và tham số đã mã hóa |
| `gasLimit` | Số gas tối đa chịu chi |
| `maxFeePerGas` | Giá tối đa cho mỗi đơn vị gas |
| `maxPriorityFeePerGas` | Tiền "boa" tối đa cho validator, mỗi đơn vị gas |
| `v, r, s` | Chữ ký (bài 3). Từ chữ ký khôi phục được khóa công khai, nên không cần trường `from` |

Ba trường đầu và chữ ký bạn đã gặp trong blockchain mini. Phần mới là `data` và gas.

#### Gas: vì sao chạy code phải trả tiền

Mỗi phép tính trên Ethereum được hàng nghìn node chạy lại. Nếu chạy code miễn phí, chỉ cần một vòng lặp vô hạn là treo cả mạng. Ethereum giải quyết bằng **gas**: mỗi lệnh của máy ảo có giá cố định tính bằng gas, giao dịch phải trả cho tổng số gas đã dùng.

Một số mức giá để có cảm giác:

| Thao tác | Gas (xấp xỉ) |
|---|---|
| Cộng hai số | 3 |
| Đọc một ô storage (lần đầu trong giao dịch) | 2.100 |
| Ghi một ô storage từ 0 sang khác 0 | 20.000 trở lên |
| Phí cơ bản của mọi giao dịch | 21.000 |
| Chuyển ETH đơn giản | 21.000 |
| Chuyển một token ERC-20 | khoảng 35.000–65.000 |
| Deploy một contract nhỏ | vài trăm nghìn tới vài triệu |

Đọc và ghi **storage** (dữ liệu lưu vĩnh viễn trên chain) đắt hơn tính toán hàng nghìn lần, vì mọi node phải lưu nó mãi mãi. Đây là nguyên tắc số một khi tối ưu smart contract: hạn chế ghi storage.

**Phí giao dịch** = gas đã dùng × giá mỗi gas. Từ EIP-1559 (8/2021), giá mỗi gas gồm hai phần:

- **Base fee**: do giao thức quyết định, tự tăng khi block trước đầy hơn một nửa, tự giảm khi vắng hơn, tối đa ±12,5% mỗi block. Base fee bị **đốt** (hủy), không ai nhận.
- **Priority fee**: tiền boa cho validator để được ưu tiên.

Ví dụ: chuyển ETH dùng 21.000 gas, base fee 10 gwei, boa 1 gwei: phí là 21.000 × 11 gwei = 231.000 gwei = 0,000231 ETH. Nếu giao dịch hết gas giữa chừng (vượt `gasLimit`), mọi thay đổi bị hoàn tác **nhưng phí vẫn bị trừ**, vì các node đã tốn công chạy.

Đơn vị ETH:

| Đơn vị | Bằng |
|---|---|
| 1 wei | đơn vị nhỏ nhất |
| 1 gwei | 10^9 wei (dùng để nói giá gas) |
| 1 ether | 10^18 wei |

Trong code, **luôn làm việc với wei** dưới dạng số nguyên lớn, chỉ đổi sang ETH khi hiển thị. JavaScript `number` không chứa nổi 10^18 chính xác, phải dùng `BigInt`.

#### EVM: máy ảo của Ethereum

**EVM** (Ethereum Virtual Machine) là máy ảo chạy code contract:

- **Máy ngăn xếp** (stack machine) với từ 256 bit. Mọi số đều là 256 bit, nên `uint256` là kiểu số mặc định trong Solidity.
- Code contract là **bytecode**: chuỗi các lệnh như `PUSH1`, `ADD`, `SSTORE`, `CALL`. Bạn viết Solidity, trình biên dịch `solc` dịch ra bytecode.
- **Tất định tuyệt đối**: không có số ngẫu nhiên thật, không đọc file, không gọi mạng, không biết giờ hệ thống. Thứ duy nhất "thay đổi theo thời gian" contract đọc được là thông tin của block hiện tại (số block, timestamp do validator đặt).
- Ba vùng dữ liệu:

| Vùng | Tồn tại bao lâu | Giá |
|---|---|---|
| **Storage** | Vĩnh viễn, gắn với contract | Rất đắt |
| **Memory** | Trong một lần gọi hàm | Rẻ |
| **Calldata** | Dữ liệu đầu vào của giao dịch, chỉ đọc | Rẻ nhất |

Vì EVM tất định và không gọi được mạng, contract **không tự biết giá ETH hay thời tiết**. Muốn có dữ liệu ngoài đời, phải có ai đó đưa vào chain bằng giao dịch. Đó là bài toán **oracle**, bài 15 sẽ bàn.

Nhiều chain khác (Polygon, BNB Chain, Avalanche C-Chain, và hầu hết Layer 2 như Arbitrum, Optimism, Base) chạy EVM hoặc tương thích EVM. Contract Solidity của bạn deploy lên đó gần như không cần sửa.

#### ABI: cách gọi một hàm của contract

Khi bạn gọi `transfer(0xBob…, 100)` trên một contract token, trường `data` của giao dịch chứa gì? EVM không biết tên hàm, nó chỉ thấy byte. Quy ước gọi hàm gọi là **ABI** (Application Binary Interface):

1. **4 byte đầu** là **function selector**: 4 byte đầu của `keccak256("transfer(address,uint256)")`, tức `0xa9059cbb`.
2. Phần sau là các tham số, mỗi tham số mã hóa thành 32 byte.

```
0xa9059cbb                                                          ← selector
00000000000000000000000070997970c51812dc3a010c7d01b50e0d17dc79c8    ← address, đệm thành 32 byte
0000000000000000000000000000000000000000000000000000000000000064    ← 100
```

Contract nhìn 4 byte đầu để biết bạn muốn gọi hàm nào. File ABI dạng JSON mà trình biên dịch sinh ra mô tả mọi hàm, tham số và event, để thư viện như viem tự làm việc mã hóa và giải mã này cho bạn (bài 13).

#### Vòng đời một giao dịch

Ghép mọi thứ lại, đây là đường đi của một giao dịch từ lúc bạn bấm "Xác nhận" trong ví:

![Vòng đời giao dịch Ethereum: ví ký, RPC node, mempool, validator đưa vào block, EVM thực thi, receipt, chốt]({{ site.baseurl }}/assets/images/post_349/vong-doi-giao-dich.svg)

1. **Ví** tạo giao dịch, hỏi node nonce hiện tại và giá gas gợi ý, **ký** bằng khóa bí mật.
2. Ví gửi giao dịch đã ký tới một **RPC node** (của Infura, Alchemy, hoặc node tự chạy) qua lệnh JSON-RPC `eth_sendRawTransaction`. Bạn nhận lại **hash giao dịch** ngay.
3. Node kiểm tra (chữ ký, nonce, đủ tiền trả phí tối đa) rồi lan truyền giao dịch vào **mempool** của mạng.
4. **Validator** được chọn cho slot hiện tại gom các giao dịch phí cao vào block.
5. Mỗi node chạy giao dịch trong **EVM**, cập nhật trạng thái.
6. Kết quả được ghi vào **receipt**: thành công hay thất bại (`status`), gas đã dùng, và các **log** (event) mà contract phát ra.
7. Sau khoảng 13 phút, block được **chốt** (bài 8).

Một giao dịch **thất bại** (revert) vẫn nằm trong block, vẫn mất phí, chỉ có điều mọi thay đổi trạng thái của nó bị hủy. Đây là lý do các thư viện luôn **mô phỏng** giao dịch trước khi gửi (bài 13).

#### Thực hành: Foundry và một Ethereum trên máy bạn

**Foundry** là bộ công cụ phát triển Ethereum viết bằng Rust, gồm:

- `forge`: biên dịch, test, deploy contract.
- `cast`: "dao đa năng" dòng lệnh để gọi RPC, gửi giao dịch, đổi đơn vị, mã hóa ABI.
- `anvil`: một node Ethereum local, khởi động trong một giây, có sẵn tài khoản nhiều ETH.
- `chisel`: REPL để thử nhanh Solidity.

Cài đặt (macOS, Linux; Windows dùng WSL):

```bash
curl -L https://foundry.paradigm.xyz | bash
foundryup
```

Lệnh đầu cài `foundryup`, trình cài đặt và cập nhật của Foundry. Lệnh sau tải bản mới nhất của bốn công cụ. Như mọi lệnh kiểu `curl | bash`, bạn có thể mở URL ra đọc script trước khi chạy.

Chạy node local trong một terminal riêng:

```bash
anvil
```
```
Available Accounts
==================

(0) 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 (10000.000000000000000000 ETH)
(1) 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 (10000.000000000000000000 ETH)
...

Private Keys
==================

(0) 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
(1) 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
...

Chain ID
==================

31337
...
Listening on 127.0.0.1:8545
```

Anvil tạo 10 tài khoản, mỗi tài khoản 10.000 ETH (giả). Các khóa bí mật này **công khai cho cả thế giới**, vì chúng sinh ra từ một bộ 12 từ cố định mà mọi công cụ (Foundry, Hardhat) đều dùng. Chỉ dùng chúng trên mạng local. Ai gửi tiền thật vào các địa chỉ này sẽ bị bot rút sạch trong vài giây.

Mở terminal khác, dùng `cast`. Cho gọn, lưu địa chỉ và khóa vào biến:

```bash
export RPC=http://127.0.0.1:8545
export ALICE=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
export ALICE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
export BOB=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

Hỏi số block và số dư:

```bash
cast block-number --rpc-url $RPC
cast balance $BOB --rpc-url $RPC
cast balance $BOB --ether --rpc-url $RPC
```

`cast balance` trả về **wei**: `10000000000000000000000`, tức 10^22. Thêm `--ether` để đổi sang ETH cho dễ đọc.

Alice gửi Bob 1,5 ETH:

```bash
cast send $BOB --value 1.5ether --private-key $ALICE_KEY --rpc-url $RPC
```

`cast` in ra receipt: `blockNumber`, `gasUsed` (đúng 21000), `status` (1, tức thành công), `transactionHash`. Lấy hash đó và xem lại:

```bash
cast tx <hash> --rpc-url $RPC        # giao dịch: from, to, value, nonce, gas…
cast receipt <hash> --rpc-url $RPC   # kết quả thực thi
cast nonce $ALICE --rpc-url $RPC     # 1: Alice đã gửi một giao dịch
```

Anvil mặc định tạo block ngay khi có giao dịch, nên không phải chờ 12 giây.

Vài lệnh `cast` tiện cho các phần lý thuyết ở trên:

```bash
cast sig "transfer(address,uint256)"            # 0xa9059cbb, function selector
cast keccak "transfer(address,uint256)"         # hash đầy đủ, 4 byte đầu chính là selector
cast calldata "transfer(address,uint256)" $BOB 100   # trường data hoàn chỉnh
cast to-wei 1.5                                 # 1500000000000000000
cast from-wei 21000000000000                    # 0.000021 ETH (phí ở ví dụ trên nếu giá gas 1 gwei)
```

Cuối cùng, mọi công cụ đều nói chuyện với node qua **JSON-RPC** trên HTTP. Gọi thẳng bằng `curl` để thấy không có gì bí ẩn:

```bash
curl -s -X POST -H 'content-type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' $RPC
```
```
{"jsonrpc":"2.0","id":1,"result":"0x1"}
```

Kết quả `0x1` là số block dạng hex: block 1, chính là block chứa giao dịch gửi tiền vừa rồi.

#### Mạng thử nghiệm

Giữa máy local và mainnet là **testnet**: mạng công khai, chạy như thật, nhưng ETH không có giá trị. Testnet chính hiện nay của Ethereum là **Sepolia** (chain ID 11155111). Lấy ETH Sepolia miễn phí ở các trang "faucet" (Google Cloud, Alchemy và nhiều bên khác có faucet), thường cần đăng nhập để chống bot. Bài 14 sẽ deploy lên Sepolia.

#### Tóm tắt

- Ethereum là cỗ máy trạng thái chạy code: tài khoản EOA do khóa bí mật điều khiển, tài khoản contract do code điều khiển. Contract không tự chạy.
- Mọi lệnh EVM có giá gas. Ghi storage đắt nhất. Phí = gas dùng × (base fee + priority fee), base fee bị đốt.
- Gọi contract là gửi giao dịch có `data` = selector 4 byte + tham số mã hóa theo ABI.
- Giao dịch revert vẫn mất phí. Mọi thao tác đi qua JSON-RPC.
- Foundry: `anvil` chạy chain local, `cast` thao tác dòng lệnh, `forge` cho contract.

Bài tiếp theo viết smart contract đầu tiên bằng **Solidity** và test nó với `forge`.
