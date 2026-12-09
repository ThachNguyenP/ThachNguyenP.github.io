---
layout: post
title:  "350. Blockchain từ khái niệm tới thực hành (Bài 10: Solidity cơ bản với Foundry)."
date:   2026-12-06 14:09:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ethereum, Solidity]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Bài này viết smart contract đầu tiên: một **hũ tiền tip** (TipJar). Ai cũng gửi được ETH kèm một lời nhắn, chỉ chủ hũ rút được tiền. Contract nhỏ nhưng chạm vào gần hết những thứ cơ bản của Solidity: biến trạng thái, mapping, struct, mảng, event, lỗi tùy chỉnh, modifier, nhận và gửi ETH. Ta sẽ viết test bằng Solidity với Foundry, rồi deploy lên chain local.

Cần có Foundry và `anvil` đã cài ở bài 9.

#### Tạo dự án

```bash
forge init tipjar
cd tipjar
rm src/Counter.sol test/Counter.t.sol script/Counter.s.sol
```

`forge init` tạo một dự án mẫu (contract `Counter`), ta xóa đi để viết từ đầu. Cấu trúc thư mục:

```
tipjar/
├── foundry.toml      # cấu hình
├── src/              # contract
├── test/             # test, viết bằng Solidity
├── script/           # script deploy
└── lib/forge-std/    # thư viện test của Foundry (cài sẵn dạng git submodule)
```

#### Contract TipJar

File `src/TipJar.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Hũ tiền tip: ai cũng gửi ETH kèm lời nhắn được, chỉ chủ hũ rút được tiền.
contract TipJar {
    struct Tip {
        address from;
        uint256 amount;
        string message;
        uint64 timestamp;
    }

    address public immutable owner;
    Tip[] private tips;
    mapping(address => uint256) public totalBy;

    event Tipped(address indexed from, uint256 amount, string message);
    event Withdrawn(address indexed to, uint256 amount);

    error NotOwner();
    error ZeroTip();
    error MessageTooLong();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor() {
        owner = msg.sender;
    }

    function tip(string calldata message) external payable {
        if (msg.value == 0) revert ZeroTip();
        if (bytes(message).length > 280) revert MessageTooLong();

        tips.push(Tip(msg.sender, msg.value, message, uint64(block.timestamp)));
        totalBy[msg.sender] += msg.value;
        emit Tipped(msg.sender, msg.value, message);
    }

    function tipCount() external view returns (uint256) {
        return tips.length;
    }

    function getTip(uint256 index) external view returns (Tip memory) {
        return tips[index];
    }

    function withdraw() external onlyOwner {
        uint256 amount = address(this).balance;
        emit Withdrawn(owner, amount);
        (bool ok,) = owner.call{value: amount}("");
        if (!ok) revert TransferFailed();
    }
}
```

Giờ đi từng phần.

#### Khung của một file Solidity

- `// SPDX-License-Identifier: MIT`: giấy phép mã nguồn. Trình biên dịch cảnh báo nếu thiếu, vì code contract thường được công khai.
- `pragma solidity ^0.8.24;`: dùng trình biên dịch từ 0.8.24 trở lên, dưới 0.9. Foundry tự tải đúng phiên bản `solc`.
- `contract TipJar { … }`: giống `class` trong ngôn ngữ khác. Sau khi deploy, mỗi contract có một địa chỉ riêng.

#### Biến trạng thái và kiểu dữ liệu

Biến khai báo ở cấp contract là **biến trạng thái**, lưu trong **storage**, tồn tại vĩnh viễn trên chain (và đắt, như bài 9 đã nói).

| Kiểu | Ví dụ | Ghi chú |
|---|---|---|
| `uint256`, `uint64`, `uint8`… | `uint256 amount` | Số nguyên không dấu. Không có số thực |
| `int256` | `int256 delta` | Số nguyên có dấu |
| `bool` | `bool done` | |
| `address` | `address owner` | 20 byte. `address payable` gửi được ETH |
| `bytes32` | `bytes32 hash` | Mảng byte cố định, rẻ hơn `string` |
| `string`, `bytes` | `string message` | Độ dài thay đổi, đắt |
| `mapping(K => V)` | `mapping(address => uint256)` | Bảng băm. Mọi khóa đều "tồn tại" với giá trị mặc định 0, không duyệt được |
| `T[]` | `Tip[] tips` | Mảng động |
| `struct` | `struct Tip { … }` | Gom nhiều trường |

Từ Solidity 0.8, **phép tính tràn số tự động revert**. `uint8 x = 255; x + 1` không quay về 0 mà làm giao dịch thất bại. Trước 0.8, tràn số âm thầm xảy ra và là nguồn của nhiều vụ hack (bài 12).

`immutable` cho biến chỉ gán một lần trong `constructor`, sau đó nằm thẳng trong bytecode, đọc rẻ như hằng số. `constant` cho giá trị biết trước lúc biên dịch.

#### Biến toàn cục có sẵn

Trong mọi hàm, Solidity cho đọc thông tin về lời gọi và block hiện tại:

| Biến | Ý nghĩa |
|---|---|
| `msg.sender` | Địa chỉ **trực tiếp** gọi hàm này (EOA hoặc contract khác) |
| `msg.value` | Số wei gửi kèm lời gọi |
| `block.timestamp` | Thời gian của block hiện tại (giây) |
| `block.number` | Số block hiện tại |
| `address(this).balance` | Số dư ETH của chính contract |

`msg.sender` là nền tảng của mọi kiểm tra quyền. Không thể giả mạo nó: nó là người đã ký giao dịch (hoặc contract đã gọi), đã được xác minh bằng chữ ký.

#### Hàm: visibility và mutability

Mỗi hàm khai báo **ai được gọi**:

| Từ khóa | Gọi từ bên ngoài | Gọi từ trong contract | Contract con |
|---|---|---|---|
| `external` | Có | Không (trừ `this.f()`) | |
| `public` | Có | Có | Có |
| `internal` | Không | Có | Có |
| `private` | Không | Có | Không |

Lưu ý: `private` chỉ ngăn **contract khác** đọc. Mọi dữ liệu trên blockchain đều công khai, ai cũng đọc được storage của contract bằng `cast storage`. **Không bao giờ lưu bí mật trong contract**, kể cả biến `private`.

Và hàm **làm gì với trạng thái**:

- `view`: chỉ đọc. Gọi từ bên ngoài **miễn phí**, không cần giao dịch (node chạy cục bộ và trả kết quả).
- `pure`: không đọc cũng không ghi trạng thái.
- `payable`: nhận được ETH kèm theo. Gửi ETH vào hàm không `payable` thì giao dịch revert.
- Không có gì: đọc và ghi được, cần giao dịch, tốn gas.

Biến `public` tự sinh hàm đọc cùng tên: `owner()` và `totalBy(address)` tồn tại dù ta không viết.

`string calldata message` khai báo vị trí dữ liệu: tham số `calldata` đọc thẳng từ dữ liệu giao dịch, không copy, rẻ nhất. `Tip memory` trong `getTip` là bản copy tạm thời trong bộ nhớ.

#### Event

```solidity
event Tipped(address indexed from, uint256 amount, string message);
// ...
emit Tipped(msg.sender, msg.value, message);
```

Event được ghi vào **log** trong receipt của giao dịch. Contract không đọc được log, nhưng ứng dụng bên ngoài thì có: website hiển thị danh sách tip, backend theo dõi giao dịch đều dựa vào event. Ghi log rẻ hơn ghi storage nhiều lần.

Tham số `indexed` (tối đa 3) cho phép **lọc** nhanh: "lấy mọi event `Tipped` có `from` là địa chỉ X". Bài 13 sẽ đọc event bằng JavaScript.

#### Lỗi và modifier

```solidity
error NotOwner();

modifier onlyOwner() {
    if (msg.sender != owner) revert NotOwner();
    _;
}

function withdraw() external onlyOwner { … }
```

`revert` hủy toàn bộ thay đổi của giao dịch và trả về một lỗi. Có ba cách viết:

```solidity
require(msg.value > 0, "zero tip");   // kiểu cũ: chuỗi lỗi, tốn gas lưu chuỗi
if (msg.value == 0) revert ZeroTip(); // lỗi tùy chỉnh: chỉ 4 byte selector, rẻ hơn
assert(total >= 0);                   // dành cho điều "không bao giờ được xảy ra"
```

Code mới nên dùng lỗi tùy chỉnh (custom error). Lỗi cũng có thể mang tham số: `error InsufficientBalance(uint256 have, uint256 need);`.

**Modifier** là đoạn code bọc quanh hàm. Dấu `_` là chỗ thân hàm được chèn vào. `onlyOwner` là modifier phổ biến nhất trong mọi contract.

#### Gửi ETH ra ngoài

```solidity
(bool ok,) = owner.call{value: amount}("");
if (!ok) revert TransferFailed();
```

Có ba cách gửi ETH: `transfer`, `send`, `call`. Hai cách đầu chỉ chuyển kèm 2.300 gas, có thể làm hỏng việc nhận tiền của ví contract (ví đa chữ ký chẳng hạn). Cách được khuyên dùng hiện nay là `call`, và **luôn kiểm tra kết quả**: `call` không tự revert khi thất bại, nó trả về `false`.

Gửi ETH là **gọi ra ngoài**: người nhận có thể là contract và chạy code của họ ngay lúc nhận tiền. Đây là nguồn của lỗ hổng reentrancy, sẽ phân tích (và tự tấn công) ở bài 12. Trong `withdraw`, ta phát event trước và chỉ gọi ra ngoài ở dòng cuối cùng, một thói quen tốt.

#### Viết test

Foundry cho viết test **bằng chính Solidity**. File `test/TipJar.t.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {TipJar} from "../src/TipJar.sol";

contract TipJarTest is Test {
    TipJar jar;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function setUp() public {
        vm.prank(owner); // lệnh kế tiếp được gửi "từ" owner
        jar = new TipJar();
        vm.deal(alice, 10 ether); // cho alice 10 ETH
    }

    function test_Tip() public {
        vm.prank(alice);
        jar.tip{value: 1 ether}(unicode"Cảm ơn bài viết!");

        assertEq(address(jar).balance, 1 ether);
        assertEq(jar.tipCount(), 1);
        assertEq(jar.totalBy(alice), 1 ether);
        assertEq(jar.getTip(0).from, alice);
    }

    function test_RevertWhen_TipIsZero() public {
        vm.expectRevert(TipJar.ZeroTip.selector);
        jar.tip("hi");
    }

    function test_EmitsTipped() public {
        vm.expectEmit(true, false, false, true);
        emit TipJar.Tipped(alice, 1 ether, "hi");

        vm.prank(alice);
        jar.tip{value: 1 ether}("hi");
    }

    function test_OnlyOwnerCanWithdraw() public {
        vm.prank(alice);
        jar.tip{value: 2 ether}("hi");

        vm.prank(alice);
        vm.expectRevert(TipJar.NotOwner.selector);
        jar.withdraw();

        vm.prank(owner);
        jar.withdraw();
        assertEq(owner.balance, 2 ether);
        assertEq(address(jar).balance, 0);
    }

    function testFuzz_Tip(uint96 amount) public {
        vm.assume(amount > 0);
        vm.deal(alice, amount);
        vm.prank(alice);
        jar.tip{value: amount}("fuzz");
        assertEq(address(jar).balance, amount);
    }
}
```

Mỗi hàm bắt đầu bằng `test` là một test case. `setUp` chạy lại trước **từng** test, nên các test không ảnh hưởng nhau.

Biến `vm` là "cheatcode" của Foundry, cho phép làm những việc không thể làm trên chain thật:

| Cheatcode | Tác dụng |
|---|---|
| `vm.prank(addr)` | Lời gọi kế tiếp có `msg.sender` là `addr` |
| `vm.startPrank(addr)` / `vm.stopPrank()` | Như trên, cho nhiều lời gọi |
| `vm.deal(addr, amount)` | Đặt số dư ETH của `addr` |
| `vm.expectRevert(…)` | Lời gọi kế tiếp phải revert với lỗi này |
| `vm.expectEmit(…)` | Lời gọi kế tiếp phải phát event giống event được `emit` ngay sau đó |
| `vm.warp(t)` | Đặt `block.timestamp` (tua thời gian, dùng ở bài 14) |
| `makeAddr("alice")` | Tạo một địa chỉ có nhãn, dễ đọc trong log |

`vm.expectEmit(true, false, false, true)` nghĩa là: so tham số indexed thứ nhất (`from`), bỏ qua indexed thứ hai và ba (không có), và so phần dữ liệu không indexed (`amount`, `message`).

Chuỗi có dấu tiếng Việt phải viết `unicode"Cảm ơn bài viết!"`. Chuỗi thường trong Solidity chỉ chấp nhận ký tự ASCII.

**`testFuzz_Tip`** là **fuzz test**: hàm có tham số, Foundry tự sinh 256 giá trị ngẫu nhiên (ưu tiên các giá trị biên như 0, 1, số lớn nhất) và chạy test với từng giá trị. `vm.assume` loại bỏ đầu vào không phù hợp. Fuzz test rất hợp với smart contract, nơi lỗi thường nằm ở các con số biên mà ta không nghĩ tới.

Chạy:

```bash
forge test
```
```
Ran 5 tests for test/TipJar.t.sol:TipJarTest
[PASS] testFuzz_Tip(uint96) (runs: 256, μ: …, ~: …)
[PASS] test_EmitsTipped() (gas: …)
[PASS] test_OnlyOwnerCanWithdraw() (gas: …)
[PASS] test_RevertWhen_TipIsZero() (gas: …)
[PASS] test_Tip() (gas: …)
Suite result: ok. 5 passed; 0 failed; 0 skipped
```

Foundry in số gas mỗi test dùng (mình lược đi vì nó thay đổi theo phiên bản trình biên dịch). Thêm `-vvvv` để xem toàn bộ cây lời gọi của test thất bại, cực kỳ hữu ích khi debug. Thêm `--gas-report` để xem chi phí gas của từng hàm trong contract.

#### Deploy lên anvil

Để địa chỉ contract khớp với bài viết, khởi động lại `anvil` cho chain sạch (Ctrl+C rồi chạy lại `anvil`). Dùng lại các biến của bài 9, thêm khóa của Bob:

```bash
export RPC=http://127.0.0.1:8545
export ALICE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
export BOB_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d

forge create src/TipJar.sol:TipJar --rpc-url $RPC --private-key $ALICE_KEY --broadcast
```
```
Deployer: 0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
Deployed to: 0x5FbDB2315678afecb367f032d93F642f64180aa3
Transaction hash: 0x…
```

Địa chỉ contract tính từ địa chỉ người deploy và nonce của họ, nên trên anvil mới khởi động, contract đầu tiên Alice deploy **luôn** ở `0x5FbDB2315678afecb367f032d93F642f64180aa3`. Bạn sẽ gặp địa chỉ này trong rất nhiều tutorial.

Bob gửi tip, rồi đọc dữ liệu:

```bash
export JAR=0x5FbDB2315678afecb367f032d93F642f64180aa3

cast send $JAR "tip(string)" "Bai viet hay" --value 0.1ether --private-key $BOB_KEY --rpc-url $RPC

cast call $JAR "tipCount()(uint256)" --rpc-url $RPC
cast call $JAR "getTip(uint256)((address,uint256,string,uint64))" 0 --rpc-url $RPC
cast balance $JAR --ether --rpc-url $RPC
```

`cast send` tạo giao dịch (tốn gas, thay đổi trạng thái). `cast call` chỉ đọc (miễn phí, không có giao dịch). Phần `(uint256)` sau tên hàm là kiểu trả về để `cast` giải mã kết quả. Kết quả lần lượt là `1`, bộ giá trị `(0x70997970…, 100000000000000000 [1e17], "Bai viet hay", <timestamp>)`, và `0.1` ETH.

Bob thử rút tiền:

```bash
cast send $JAR "withdraw()" --private-key $BOB_KEY --rpc-url $RPC
```

`cast` báo lỗi: giao dịch sẽ bị revert với dữ liệu lỗi `0x30cd7471` (tùy phiên bản, `cast` có thể giải mã luôn thành tên lỗi). Đó là selector của lỗi `NotOwner()`, kiểm tra bằng <mark>cast sig "NotOwner()"</mark>. Lưu ý giao dịch **chưa được gửi**: `cast` ước lượng gas trước, thấy sẽ revert nên dừng lại, Bob không mất phí. Alice rút thì thành công:

```bash
cast send $JAR "withdraw()" --private-key $ALICE_KEY --rpc-url $RPC
cast balance $JAR --ether --rpc-url $RPC   # 0: hũ đã trống
```

#### Tóm tắt

- Biến trạng thái nằm trong storage, vĩnh viễn và đắt. Từ 0.8, tràn số tự revert.
- `msg.sender` là người gọi trực tiếp, nền tảng của mọi kiểm tra quyền. Dữ liệu `private` vẫn ai cũng đọc được.
- Dùng custom error để revert, modifier để tái sử dụng điều kiện, event để ứng dụng bên ngoài theo dõi.
- Gửi ETH bằng `call` và kiểm tra kết quả. Gọi ra ngoài luôn để cuối.
- Foundry test bằng Solidity: `vm.prank`, `vm.deal`, `vm.expectRevert`, fuzz test có sẵn.

Bài tiếp theo dùng những kiến thức này để làm thứ phổ biến nhất trên Ethereum: **token**.
