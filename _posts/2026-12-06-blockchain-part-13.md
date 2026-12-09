---
layout: post
title:  "353. Blockchain từ khái niệm tới thực hành (Bài 13: Kết nối ứng dụng với smart contract)."
date:   2026-12-06 14:12:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ethereum, Javascript]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Người dùng không gõ `cast send`. Họ mở một trang web, bấm nút, ví hiện lên hỏi xác nhận. Bài này nối contract với thế giới bên ngoài: kiến trúc của một ứng dụng blockchain (thường gọi là **dApp**), cách đọc dữ liệu, gửi giao dịch, bắt lỗi và theo dõi event bằng JavaScript với thư viện **viem**. Bài 14 sẽ dùng tất cả để làm một trang web hoàn chỉnh.

#### Kiến trúc một dApp

![Kiến trúc dApp: trình duyệt, ví, RPC node, blockchain, indexer và database]({{ site.baseurl }}/assets/images/post_353/kien-truc-dapp.svg)

| Thành phần | Vai trò |
|---|---|
| **Frontend** | Trang web bình thường (HTML, React…). Đọc dữ liệu từ chain, tạo giao dịch |
| **Ví** (MetaMask, Rabby, ví trên điện thoại) | Giữ khóa bí mật, hiển thị giao dịch cho người dùng duyệt, ký |
| **RPC node** | Cổng vào blockchain qua JSON-RPC. Tự chạy node hoặc thuê dịch vụ (Infura, Alchemy, QuickNode…) |
| **Smart contract** | Logic và dữ liệu "thật" |
| **Indexer + database** | Đọc event từ chain, lưu vào database để truy vấn nhanh |
| **Backend** (nếu có) | Những gì không nên hoặc không thể làm trên chain: gửi email, xử lý ảnh, API cho mobile |

Hai nguyên tắc:

1. **Frontend không bao giờ giữ khóa bí mật của người dùng.** Nó chỉ tạo giao dịch chưa ký và nhờ ví ký. Khóa không rời khỏi ví.
2. **Chain là nguồn sự thật**, database của indexer chỉ là bản sao để truy vấn cho nhanh. Khi lệch nhau, tin chain.

#### Chuẩn bị

Chạy `anvil` mới (để địa chỉ khớp với bài), deploy `DongToken` từ dự án `tokens` của bài 11, rồi in cho Alice 1 triệu DONG:

```bash
export RPC=http://127.0.0.1:8545
export ALICE=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
export ALICE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80

cd tokens
forge create src/DongToken.sol:DongToken --rpc-url $RPC --private-key $ALICE_KEY --broadcast \
  --constructor-args $ALICE
# Deployed to: 0x5FbDB2315678afecb367f032d93F642f64180aa3

export TOKEN=0x5FbDB2315678afecb367f032d93F642f64180aa3
cast send $TOKEN "mint(address,uint256)" $ALICE 1000000000000 --private-key $ALICE_KEY --rpc-url $RPC
cast call $TOKEN "balanceOf(address)(uint256)" $ALICE --rpc-url $RPC
```

`1000000000000` là 1 triệu DONG với 6 decimals (10^6 × 10^6). `--constructor-args` phải đặt cuối lệnh vì nó nhận nhiều giá trị.

Tạo dự án JavaScript (cần Node.js 20 trở lên):

```bash
cd ..
mkdir app && cd app
npm init -y
npm pkg set type=module
npm install viem
```

**viem** là thư viện TypeScript/JavaScript để làm việc với Ethereum, nhẹ, kiểu dữ liệu chặt chẽ. Thư viện cũ hơn và cũng rất phổ biến là **ethers.js**, khái niệm tương tự. Ứng dụng React thường dùng **wagmi**, một lớp React hooks xây trên viem.

#### Client và ABI

File `config.js`, dùng chung cho các script:

```js
import { createPublicClient, http, parseAbi } from "viem";
import { foundry } from "viem/chains";

export const TOKEN = process.env.TOKEN;

export const erc20Abi = parseAbi([
  "function name() view returns (string)",
  "function symbol() view returns (string)",
  "function decimals() view returns (uint8)",
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
  "event Transfer(address indexed from, address indexed to, uint256 value)",
  "error ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)",
]);

export const publicClient = createPublicClient({ chain: foundry, transport: http() });
```

viem chia hai loại client:

- **Public client**: đọc dữ liệu (số dư, gọi hàm `view`, đọc event, chờ receipt). Không cần khóa.
- **Wallet client**: ký và gửi giao dịch. Cần một tài khoản (khóa bí mật, hoặc ví trong trình duyệt).

`foundry` là cấu hình có sẵn cho chain local (chain ID 31337, RPC `http://127.0.0.1:8545`). Đổi sang `sepolia` hay `mainnet` là chạy được trên mạng khác.

ABI viết dạng **chữ đọc được** bằng `parseAbi`, chỉ cần khai báo những hàm mình dùng. Trong dự án lớn, lấy ABI JSON đầy đủ từ thư mục `out/` mà `forge build` sinh ra. Có khai báo `error`, viem mới giải mã được lỗi revert thành tên lỗi và tham số.

#### Đọc dữ liệu

File `read.js`:

```js
import { formatEther, formatUnits } from "viem";
import { publicClient, TOKEN, erc20Abi } from "./config.js";

const me = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266";

const blockNumber = await publicClient.getBlockNumber();
const eth = await publicClient.getBalance({ address: me });
console.log(`block hiện tại: ${blockNumber}`);
console.log(`ETH: ${formatEther(eth)}`);

const token = { address: TOKEN, abi: erc20Abi };
const [symbol, decimals, balance] = await Promise.all([
  publicClient.readContract({ ...token, functionName: "symbol" }),
  publicClient.readContract({ ...token, functionName: "decimals" }),
  publicClient.readContract({ ...token, functionName: "balanceOf", args: [me] }),
]);
console.log(`${symbol}: ${formatUnits(balance, decimals)} (số thô: ${balance})`);
```

```bash
TOKEN=0x5FbDB2315678afecb367f032d93F642f64180aa3 node read.js
```
```
block hiện tại: 2
ETH: 9999.99…
DONG: 1000000 (số thô: 1000000000000)
```

ETH ít hơn 10.000 một chút vì đã trả phí gas cho hai giao dịch deploy và mint.

Để ý kiểu dữ liệu: `blockNumber` và `balance` là **`BigInt`** (in ra không có dấu chấm thập phân, trong code có hậu tố `n` như `10n`). viem dùng `BigInt` cho mọi số từ chain vì `Number` của JavaScript chỉ chính xác tới khoảng 9 × 10^15, trong khi 1 ETH đã là 10^18 wei. `formatUnits(balance, decimals)` đổi số thô sang chuỗi để hiển thị, `parseUnits("1.5", 6)` làm chiều ngược lại. **Không bao giờ** đổi số từ chain sang `Number` để tính toán.

`readContract` gọi hàm `view` qua `eth_call`: node chạy hàm cục bộ và trả kết quả, không tạo giao dịch, không tốn phí.

#### Gửi giao dịch

File `transfer.js`:

```js
import { createWalletClient, http, parseUnits, parseEventLogs } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { publicClient, TOKEN, erc20Abi } from "./config.js";

const [to, amount] = process.argv.slice(2);
const account = privateKeyToAccount(process.env.PRIVATE_KEY);
const walletClient = createWalletClient({ account, chain: foundry, transport: http() });

// 1. Mô phỏng trước: nếu giao dịch sẽ revert, ta biết ngay mà không tốn gas
const { request } = await publicClient.simulateContract({
  account,
  address: TOKEN,
  abi: erc20Abi,
  functionName: "transfer",
  args: [to, parseUnits(amount, 6)],
});

// 2. Ký và gửi
const hash = await walletClient.writeContract(request);
console.log(`đã gửi: ${hash}`);

// 3. Chờ vào block
const receipt = await publicClient.waitForTransactionReceipt({ hash });
console.log(`trạng thái: ${receipt.status}, block ${receipt.blockNumber}, gas ${receipt.gasUsed}`);

// 4. Đọc event trong receipt
for (const log of parseEventLogs({ abi: erc20Abi, logs: receipt.logs })) {
  console.log(log.eventName, log.args);
}
```

Bốn bước này là khuôn mẫu cho mọi giao dịch:

1. **`simulateContract`** chạy thử giao dịch trên trạng thái hiện tại. Nếu sẽ revert, nó ném lỗi ngay, người dùng không mất phí. Nó cũng trả về `request` đã điền sẵn gas và các trường khác.
2. **`writeContract`** ký và gửi, trả về hash **ngay lập tức**. Lúc này giao dịch mới vào mempool, chưa chắc thành công.
3. **`waitForTransactionReceipt`** chờ giao dịch vào block. Với giao dịch giá trị lớn, thêm `confirmations: 3` để chờ thêm vài block (bài 7), hoặc chờ block được chốt (bài 8).
4. **`parseEventLogs`** giải mã log trong receipt thành event có tên và tham số.

Chạy thử, Alice gửi Bob 250,5 DONG. Gõ địa chỉ Bob bằng tay thì rất dễ sai một chữ hoa chữ thường:

```bash
export PRIVATE_KEY=$ALICE_KEY
node transfer.js 0x70997970C51812dc3A010C7d01b50e0d17dC79C8 250.5
```
```
InvalidAddressError: Address "0x70997970C51812dc3A010C7d01b50e0d17dC79C8" is invalid.

- Address must be a hex value of 20 bytes (40 hex characters).
- Address must match its checksum counterpart.
```

Mình đã gõ `dC79C8` thay vì `dc79C8`. Đây là **mã kiểm tra EIP-55** đã nhắc ở bài 3 đang làm việc: kiểu chữ hoa thường không khớp hash của địa chỉ, viem từ chối thay vì gửi token tới một địa chỉ không ai giữ khóa. Sửa lại cho đúng:

```bash
node transfer.js 0x70997970C51812dc3A010C7d01b50e0d17dc79C8 250.5
```
```
đã gửi: 0x84059dcfb1103ffe84008009f9173f4238df9475f444d9cd37c9ec298e244280
trạng thái: success, block 3, gas 51567
Transfer {
  from: '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266',
  to: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
  value: 250500000n
}
```

Hash giao dịch và số gas của bạn có thể khác một chút (tùy phiên bản trình biên dịch). `250500000n` là 250,5 × 10^6.

Bây giờ Bob, chỉ có 250,5 DONG, thử gửi lại Alice 9999 DONG:

```bash
PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d \
  node transfer.js 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 9999
```
```
ContractFunctionExecutionError: The contract function "transfer" reverted.

Error: ERC20InsufficientBalance(address sender, uint256 balance, uint256 needed)
                               (0x70997970C51812dc3A010C7d01b50e0d17dc79C8, 250500000, 9999000000)

Contract Call:
  address:   0x5FbDB2315678afecb367f032d93F642f64180aa3
  function:  transfer(address to, uint256 amount)
  args:              (0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266, 9999000000)
  sender:    0x70997970C51812dc3A010C7d01b50e0d17dc79C8
```

Lỗi xảy ra ở bước mô phỏng, giao dịch không hề được gửi, Bob không mất phí. Nhờ có `error ERC20InsufficientBalance` trong ABI, viem giải mã ra tên lỗi và tham số: có 250,5, cần 9999. Thiếu dòng đó trong ABI, bạn chỉ nhận được "reverted with signature 0xe450d38c" khó hiểu. Trên giao diện web, bạn lấy `error.shortMessage` hoặc tên lỗi để hiển thị cho người dùng một câu dễ hiểu.

#### Theo dõi event

Phần lớn giao diện dApp dựa trên event: lịch sử giao dịch, thông báo "bạn vừa nhận tiền", bảng xếp hạng. File `watch.js`:

```js
import { formatUnits } from "viem";
import { publicClient, TOKEN, erc20Abi } from "./config.js";

// Lịch sử: mọi Transfer từ block 0 tới block hiện tại
const latest = await publicClient.getBlockNumber();
const past = await publicClient.getContractEvents({
  address: TOKEN,
  abi: erc20Abi,
  eventName: "Transfer",
  fromBlock: 0n,
  toBlock: latest,
});
for (const e of past) {
  console.log(`#${e.blockNumber} ${e.args.from} -> ${e.args.to}: ${formatUnits(e.args.value, 6)}`);
}

// Theo dõi: in ra mỗi khi có Transfer mới
console.log("đang chờ Transfer mới... (Ctrl+C để thoát)");
publicClient.watchContractEvent({
  address: TOKEN,
  abi: erc20Abi,
  eventName: "Transfer",
  fromBlock: latest + 1n,
  onLogs: (logs) => {
    for (const e of logs) {
      console.log(`mới: ${e.args.from} -> ${e.args.to}: ${formatUnits(e.args.value, 6)}`);
    }
  },
});
```

Chạy `watch.js` ở một terminal, rồi ở terminal khác cho Alice gửi Bob thêm 250,5 DONG bằng `transfer.js`:

```
#2 0x0000000000000000000000000000000000000000 -> 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266: 1000000
#3 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 -> 0x70997970C51812dc3A010C7d01b50e0d17dc79C8: 250.5
đang chờ Transfer mới... (Ctrl+C để thoát)
mới: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266 -> 0x70997970C51812dc3A010C7d01b50e0d17dc79C8: 250.5
```

Hai dòng lịch sử là lần mint ở block 2 (từ địa chỉ 0, như đã nói ở bài 11) và lần chuyển ở block 3. Dòng "mới" xuất hiện ngay khi giao dịch vừa gửi vào block.

Vài điều cần biết khi đọc event trên mạng thật:

- **Lọc theo tham số `indexed`**: thêm `args: { to: myAddress }` để chỉ lấy Transfer gửi tới mình. Node lọc giúp, rất nhanh.
- **Giới hạn khoảng block**: các nhà cung cấp RPC thường giới hạn mỗi lần `getLogs` chỉ được vài nghìn block. Đọc lịch sử dài phải chia nhỏ.
- **Reorg**: event ở block mới nhất có thể biến mất nếu block đó bị thay thế. Trên Ethereum PoS, dữ liệu quan trọng nên đọc tới block `finalized`: `getBlock({ blockTag: "finalized" })`.
- **HTTP hay WebSocket**: với `http()`, `watchContractEvent` hỏi node định kỳ (polling). Dùng `webSocket("wss://…")` để node đẩy event ngay khi có.

#### Indexer: khi đọc từ chain là không đủ

Câu hỏi như "10 người nhận nhiều DONG nhất tuần này" không thể trả lời bằng một lời gọi RPC. Contract không lưu sẵn, và quét hàng triệu event mỗi lần người dùng mở trang thì quá chậm. Giải pháp là **indexer**: một tiến trình đọc event liên tục, ghi vào database (PostgreSQL chẳng hạn), rồi phục vụ truy vấn qua API.

Tự viết thì là một vòng lặp `getContractEvents` theo từng đoạn block, cộng xử lý reorg (xóa dữ liệu của block bị thay thế). Có sẵn công cụ làm việc này: **The Graph** (định nghĩa subgraph, truy vấn bằng GraphQL), **Ponder** (viết bằng TypeScript, chạy trên server của bạn), và các dịch vụ API dữ liệu của nhà cung cấp RPC.

#### Ví trong trình duyệt

Script ở trên dùng khóa bí mật trong biến môi trường, chỉ hợp với script trên máy mình hoặc backend. Trên web, khóa nằm trong ví của người dùng. Các ví trình duyệt cung cấp một đối tượng theo chuẩn **EIP-1193**, thường là `window.ethereum`, và viem dùng nó qua transport `custom`:

```js
import { createWalletClient, custom } from "viem";
import { sepolia } from "viem/chains";

const walletClient = createWalletClient({ chain: sepolia, transport: custom(window.ethereum) });
const [account] = await walletClient.requestAddresses(); // ví hiện popup xin kết nối
const hash = await walletClient.writeContract({ ...request, account }); // ví hiện popup xác nhận
```

Phần còn lại (mô phỏng, chờ receipt, đọc event) không đổi. Khi người dùng cài nhiều ví, chuẩn mới **EIP-6963** cho phép trang web liệt kê tất cả thay vì để các ví tranh nhau `window.ethereum`. Thư viện như wagmi, RainbowKit, ConnectKit xử lý những chi tiết này và cho sẵn nút "Connect Wallet".

Nếu backend cần tự gửi giao dịch (trả thưởng tự động chẳng hạn), khóa bí mật của backend phải được bảo vệ như mật khẩu database, tốt nhất nằm trong dịch vụ quản lý khóa (AWS KMS, Google Cloud KMS) để khóa không bao giờ xuất hiện trong bộ nhớ của app. Và tài khoản đó chỉ nên giữ vừa đủ tiền cho việc nó làm.

#### Tóm tắt

- dApp gồm frontend, ví, RPC node, contract, và thường có indexer. Ví giữ khóa, chain là nguồn sự thật.
- Public client để đọc, wallet client để ký. Mọi số từ chain là `BigInt`, dùng `formatUnits`/`parseUnits` khi hiển thị.
- Mỗi giao dịch: mô phỏng, gửi, chờ receipt, đọc event. Khai báo `error` trong ABI để có thông báo lỗi rõ ràng.
- Event là nguồn dữ liệu chính cho giao diện. Đọc lịch sử dài và truy vấn phức tạp thì dùng indexer.
- Trên web, dùng ví của người dùng qua EIP-1193, không bao giờ cầm khóa bí mật của họ.

Bài tiếp theo ghép mọi thứ của phần 2 thành một dự án hoàn chỉnh: contract **gây quỹ cộng đồng**, test, deploy, và trang web kết nối ví.
