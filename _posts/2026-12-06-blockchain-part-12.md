---
layout: post
title:  "352. Blockchain từ khái niệm tới thực hành (Bài 12: Bảo mật smart contract)."
date:   2026-12-06 14:11:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ethereum, Solidity, Security]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Viết web, có bug thì sửa rồi deploy lại. Viết smart contract thì khác: code **không sửa được**, ai cũng đọc được, ai cũng gọi được, và nó **giữ tiền thật**. Một lỗi nhỏ có thể bị khai thác trong vài phút sau khi deploy, và tiền mất không lấy lại được. Bài này điểm qua các lỗ hổng phổ biến nhất. Với lỗ hổng nổi tiếng nhất, reentrancy, ta sẽ viết một contract có lỗi, tự viết contract tấn công rút sạch nó, rồi vá lại.

> Code tấn công trong bài chỉ chạy trong test, trên chain giả lập. Mục đích là hiểu để phòng thủ.

#### Vài vụ việc để thấy cái giá

| Năm | Vụ việc | Nguyên nhân | Thiệt hại |
|---|---|---|---|
| 2016 | The DAO | Reentrancy | Khoảng 3,6 triệu ETH. Ethereum phải hard fork để đảo ngược, phần không đồng ý tách thành Ethereum Classic |
| 2017 | Ví đa chữ ký Parity | Một người dùng gọi được hàm khởi tạo của thư viện dùng chung, chiếm quyền rồi hủy nó | Hơn 500 nghìn ETH bị khóa vĩnh viễn |
| 2022 | Cầu nối Ronin | Kẻ tấn công chiếm được 5 trên 9 khóa ký của validator | Khoảng 600 triệu USD |
| 2022 | Cầu nối Wormhole | Lỗi kiểm tra chữ ký, kẻ gian tự mint token không có tài sản bảo chứng | Khoảng 320 triệu USD |
| 2025 | Sàn Bybit | Giao diện web của ví đa chữ ký bị chỉnh sửa, người ký thấy giao dịch bình thường nhưng thực tế ký trao quyền điều khiển ví | Khoảng 1,5 tỷ USD |

Hai vụ đầu là lỗi trong code contract. Ba vụ sau cho thấy một điều không kém quan trọng: hệ thống blockchain còn có khóa, server, giao diện, con người, và chúng cũng là mặt trận.

#### Reentrancy: gọi lại khi chưa xong việc

Một ngân hàng đơn giản: gửi ETH vào, rút ra. File `src/Bank.sol`, phần đầu:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// ĐỪNG DÙNG: gửi tiền trước, cập nhật số dư sau.
contract VulnerableBank {
    mapping(address => uint256) public balances;

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw() external {
        uint256 amount = balances[msg.sender];
        require(amount > 0, "nothing to withdraw");

        (bool ok,) = msg.sender.call{value: amount}(""); // (1) gọi ra ngoài
        require(ok, "send failed");

        balances[msg.sender] = 0; // (2) quá muộn
    }
}
```

Đọc lướt thì thấy hợp lý. Vấn đề nằm ở thứ tự (1) và (2). Ở dòng (1), contract gửi ETH cho `msg.sender`. Nếu `msg.sender` là một **contract**, việc nhận ETH sẽ chạy hàm `receive()` của contract đó. Và trong `receive()`, nó có thể gọi lại `withdraw()`... khi dòng (2) **chưa kịp chạy**, số dư vẫn còn nguyên.

Contract tấn công, thêm vào cùng file:

```solidity
interface IBank {
    function deposit() external payable;
    function withdraw() external;
}

/// Kẻ tấn công: mỗi lần nhận ETH lại gọi withdraw() thêm lần nữa.
contract Attacker {
    IBank public immutable bank;
    address public immutable owner;
    uint256 private stake;

    constructor(IBank bank_) {
        bank = bank_;
        owner = msg.sender;
    }

    function attack() external payable {
        stake = msg.value;
        bank.deposit{value: msg.value}();
        bank.withdraw();
        payable(owner).transfer(address(this).balance);
    }

    receive() external payable {
        if (address(bank).balance >= stake) {
            bank.withdraw(); // quay lại khi bank chưa kịp trừ số dư
        }
    }
}
```

Diễn biến khi ngân hàng đang giữ 10 ETH của người khác, kẻ tấn công gửi 1 ETH:

1. `attack()` gửi 1 ETH vào ngân hàng. Ngân hàng có 11 ETH, sổ ghi kẻ tấn công có 1.
2. `attack()` gọi `withdraw()`. Ngân hàng thấy số dư 1, gửi 1 ETH cho contract tấn công.
3. Nhận ETH, `receive()` chạy. Ngân hàng còn 10 ETH, vẫn ≥ 1, nên gọi `withdraw()` **lần nữa**.
4. Ngân hàng kiểm tra số dư của kẻ tấn công: **vẫn là 1** (dòng (2) chưa chạy lần nào). Gửi tiếp 1 ETH.
5. Lặp lại tới khi ngân hàng hết tiền. Rồi các lời gọi lồng nhau lần lượt kết thúc, mỗi lời gọi đặt số dư về 0, lúc đó đã vô nghĩa.

Đây chính là kỹ thuật đã rút tiền khỏi The DAO năm 2016.

#### Tự tấn công trong test

File `test/Bank.t.sol`:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VulnerableBank, SafeBank, Attacker, IBank} from "../src/Bank.sol";

contract ReentrancyTest is Test {
    address victim = makeAddr("victim");
    address hacker = makeAddr("hacker");

    function setUp() public {
        vm.deal(victim, 10 ether);
        vm.deal(hacker, 1 ether);
    }

    function test_AttackDrainsVulnerableBank() public {
        VulnerableBank bank = new VulnerableBank();
        vm.prank(victim);
        bank.deposit{value: 10 ether}();

        vm.startPrank(hacker);
        Attacker attacker = new Attacker(IBank(address(bank)));
        attacker.attack{value: 1 ether}();
        vm.stopPrank();

        assertEq(address(bank).balance, 0);  // ngân hàng trống rỗng
        assertEq(hacker.balance, 11 ether);  // 1 ETH bỏ ra, 11 ETH mang về
        assertEq(bank.balances(victim), 10 ether); // sổ sách vẫn ghi nạn nhân có 10 ETH
    }

    function test_AttackFailsOnSafeBank() public {
        SafeBank bank = new SafeBank();
        vm.prank(victim);
        bank.deposit{value: 10 ether}();

        vm.startPrank(hacker);
        Attacker attacker = new Attacker(IBank(address(bank)));
        vm.expectRevert(bytes("send failed"));
        attacker.attack{value: 1 ether}();
        vm.stopPrank();

        assertEq(address(bank).balance, 10 ether);
        assertEq(hacker.balance, 1 ether);
    }

    /// Fuzz: gửi rồi rút bao nhiêu cũng nhận lại đúng bấy nhiêu
    function testFuzz_DepositWithdraw(uint96 amount) public {
        vm.assume(amount > 0);
        SafeBank bank = new SafeBank();
        vm.deal(victim, amount);
        vm.startPrank(victim);
        bank.deposit{value: amount}();
        bank.withdraw();
        vm.stopPrank();
        assertEq(victim.balance, amount);
        assertEq(bank.balances(victim), 0);
    }
}
```

Test đầu tiên xác nhận cuộc tấn công thành công: bỏ ra 1 ETH, mang về 11. Dòng cuối của nó đáng sợ nhất: sổ sách vẫn ghi nạn nhân có 10 ETH, nhưng ngân hàng không còn đồng nào.

Chạy với `-vvvv` để xem cây lời gọi lồng nhau 11 tầng:

```bash
forge test --match-test test_AttackDrainsVulnerableBank -vvvv
```

#### Vá: Checks, Effects, Interactions

Cách sửa là một quy tắc nên thuộc lòng, **Checks-Effects-Interactions**:

1. **Checks**: kiểm tra mọi điều kiện.
2. **Effects**: cập nhật trạng thái của mình.
3. **Interactions**: cuối cùng mới gọi ra ngoài (gửi ETH, gọi contract khác).

Thêm lớp bảo vệ thứ hai: modifier `nonReentrant` của OpenZeppelin, đặt một "khóa" khi hàm bắt đầu và mở khi kết thúc. Mọi lời gọi lại vào hàm có khóa trong lúc khóa đang đóng đều revert. Thêm vào `src/Bank.sol`:

```solidity
/// Đã sửa: Checks-Effects-Interactions + khóa chống gọi lại.
contract SafeBank is ReentrancyGuard {
    mapping(address => uint256) public balances;

    function deposit() external payable {
        balances[msg.sender] += msg.value;
    }

    function withdraw() external nonReentrant {
        uint256 amount = balances[msg.sender];         // Checks
        require(amount > 0, "nothing to withdraw");

        balances[msg.sender] = 0;                      // Effects

        (bool ok,) = msg.sender.call{value: amount}(""); // Interactions
        require(ok, "send failed");
    }
}
```

Với `SafeBank`, khi `receive()` của kẻ tấn công gọi lại `withdraw()`, lời gọi lồng bị revert (do `nonReentrant`, và kể cả không có nó thì số dư đã là 0). Lời gọi gửi ETH vì thế trả về `false`, `require(ok, "send failed")` revert toàn bộ giao dịch tấn công. Test thứ hai kiểm tra đúng điều này. Kẻ tấn công không mất gì ngoài phí gas, nhưng cũng không lấy được gì.

```bash
forge test --match-contract ReentrancyTest
```
```
Ran 3 tests for test/Bank.t.sol:ReentrancyTest
[PASS] testFuzz_DepositWithdraw(uint96) (runs: 256, μ: …, ~: …)
[PASS] test_AttackDrainsVulnerableBank() (gas: …)
[PASS] test_AttackFailsOnSafeBank() (gas: …)
Suite result: ok. 3 passed; 0 failed; 0 skipped
```

Reentrancy có nhiều biến thể: gọi lại vào **một hàm khác** của cùng contract (cross-function), gọi vào contract khác đang đọc trạng thái dở dang (read-only reentrancy). Quy tắc CEI chặn được phần lớn. Và nhớ rằng gửi token ERC-777 hay NFT bằng `safeTransferFrom` cũng gọi code của người nhận, không chỉ gửi ETH.

#### Kiểm soát quyền

Lỗi phổ biến nhất theo thống kê nhiều năm không phải thứ gì tinh vi, mà là **quên kiểm tra quyền**:

```solidity
// LỖI: ai cũng gọi được
function setOwner(address newOwner) external {
    owner = newOwner;
}

// LỖI: hàm khởi tạo của contract dạng proxy gọi lại được nhiều lần
function initialize(address admin) external {
    owner = admin;
}
```

Vụ Parity 2017 thuộc loại thứ hai. Cách phòng:

- Mọi hàm `external`/`public` làm thay đổi trạng thái: tự hỏi "ai được gọi hàm này?". Dùng `Ownable`, hoặc `AccessControl` của OpenZeppelin khi cần nhiều vai trò.
- Hàm khởi tạo của contract có thể nâng cấp dùng modifier `initializer` của OpenZeppelin để chỉ chạy được một lần.

Một lỗi khác cùng họ: dùng **`tx.origin`** để kiểm tra quyền.

```solidity
require(tx.origin == owner); // LỖI
```

`tx.origin` là EOA đã ký giao dịch gốc, còn `msg.sender` là người gọi trực tiếp. Nếu chủ ví bị lừa gọi một contract độc hại, contract đó gọi tiếp sang ví của chủ, `tx.origin` vẫn là chủ ví và kiểm tra vượt qua. Luôn dùng `msg.sender`.

#### Gọi ra ngoài và giá trị trả về

```solidity
payable(user).send(amount);          // LỖI: send trả về false khi thất bại, bị bỏ qua
token.transfer(user, amount);        // RỦI RO: vài token cũ (USDT) không trả về bool
```

- Luôn kiểm tra kết quả của `call` và `send`.
- Với ERC-20, dùng `SafeERC20` của OpenZeppelin (`token.safeTransfer(...)`), xử lý được cả token không tuân thủ chuẩn hoàn toàn. Bài 14 dùng thư viện này.

#### Tràn số

Trước Solidity 0.8, `uint8(255) + 1 == 0` mà không báo lỗi. Năm 2018, lỗi tràn số trong hàm `batchTransfer` của token BEC cho phép kẻ tấn công tạo ra lượng token khổng lồ từ hư không.

Từ 0.8, phép tính tự kiểm tra. Nhưng vẫn còn hai chỗ cần để ý:

- Khối `unchecked { … }` tắt kiểm tra để tiết kiệm gas. Chỉ dùng khi chắc chắn không tràn (ví dụ biến đếm vòng lặp).
- Ép kiểu thu hẹp như `uint64(x)` **không** kiểm tra: số lớn bị cắt bớt âm thầm. Dùng `SafeCast` của OpenZeppelin.

#### Thao túng oracle giá

Một contract cho vay cần biết giá token để tính tài sản đảm bảo. Cách ngây thơ: đọc giá hiện tại từ một sàn phi tập trung (AMM) như Uniswap. Kẻ tấn công:

1. Vay chớp nhoáng (**flash loan**) hàng triệu USD, khoản vay chỉ cần trả trong **cùng một giao dịch**, không cần tài sản đảm bảo.
2. Mua một lượng lớn token trên AMM, đẩy giá "hiện tại" lên gấp 10.
3. Thế chấp token đó vào contract cho vay, vay ra tài sản khác theo giá đã bị đẩy.
4. Bán lại token, trả khoản vay chớp nhoáng. Tất cả trong một giao dịch.

Rất nhiều vụ hack DeFi theo kịch bản này. Cách phòng: dùng nguồn giá chống thao túng như **Chainlink** (tổng hợp từ nhiều nguồn ngoài chain), hoặc giá trung bình theo thời gian (TWAP), và kiểm tra dữ liệu giá không quá cũ (bài 15).

#### Front-running và MEV

Mempool là công khai. Mọi người thấy giao dịch của bạn **trước khi** nó vào block, và validator được quyền sắp xếp thứ tự giao dịch trong block. Hệ quả:

- **Sandwich attack**: bạn đặt lệnh mua lớn trên AMM. Bot thấy, chèn lệnh mua **trước** bạn (đẩy giá lên), để bạn mua giá cao, rồi bán **ngay sau** bạn. Bạn chịu thiệt, bot ăn chênh lệch.
- Bất kỳ hàm "ai gọi trước người đó thắng" (giải đố nhận thưởng, mint NFT giới hạn) đều bị bot chặn đầu bằng phí gas cao hơn.

Giá trị mà người sắp xếp giao dịch khai thác được gọi là **MEV** (Maximal Extractable Value). Cách giảm thiểu:

- Ứng dụng swap luôn đặt **giới hạn trượt giá** (`minAmountOut`): nhận ít hơn mức này thì revert.
- Dùng sơ đồ **commit-reveal**: bước 1 gửi hash của lựa chọn, bước 2 mới công bố lựa chọn. Bot thấy hash cũng không biết bạn chọn gì.
- Gửi giao dịch qua kênh riêng (private mempool) thay vì mempool công khai.

#### Các lỗi khác cần biết

- **Số ngẫu nhiên từ dữ liệu block**: `uint256(keccak256(abi.encode(block.timestamp)))` không ngẫu nhiên, validator và contract khác đều tính trước được. Dùng Chainlink VRF hoặc commit-reveal.
- **Vòng lặp không giới hạn**: lặp qua một mảng mà ai cũng thêm phần tử được. Mảng đủ dài thì hàm vượt giới hạn gas của block và **không bao giờ chạy được nữa**. Tiền nằm trong đó bị khóa vĩnh viễn.
- **Đẩy tiền thay vì kéo**: hàm trả tiền cho 100 người trong một vòng lặp, chỉ cần một người nhận là contract cố tình revert khi nhận ETH là cả hàm hỏng. Cho mỗi người tự gọi hàm rút tiền của mình (pull payment).
- **Phát lại chữ ký**: contract nhận chữ ký ngoài chain (như `permit`) phải gắn chữ ký với `nonce`, `chainId` và địa chỉ contract. Dùng chuẩn **EIP-712**.
- **Proxy và `delegatecall`**: contract nâng cấp được chạy code của contract khác trên storage của mình. Sai bố cục storage giữa các phiên bản là ghi đè dữ liệu. Dùng các mẫu proxy chuẩn của OpenZeppelin, đừng tự chế.

#### Công cụ và quy trình

Không có công cụ nào đảm bảo contract an toàn, nhưng mỗi lớp bắt được một loại lỗi:

| Lớp | Công cụ | Bắt được |
|---|---|---|
| Unit test | `forge test` | Logic sai trong các kịch bản bạn nghĩ tới |
| Fuzz test | `forge test` với hàm có tham số | Giá trị biên bạn không nghĩ tới |
| Invariant test | Foundry invariant | Các "luật bất biến" bị phá qua chuỗi lời gọi ngẫu nhiên. Ví dụ: tổng số dư trên sổ luôn bằng số ETH contract giữ |
| Phân tích tĩnh | Slither (<mark>pip install slither-analyzer</mark> rồi <mark>slither .</mark>) | Mẫu lỗi đã biết: reentrancy, thiếu kiểm tra quyền, biến chưa khởi tạo… Chạy trên `VulnerableBank`, Slither cảnh báo reentrancy ngay |
| Kiểm toán | Công ty kiểm toán, cuộc thi audit | Lỗi logic nghiệp vụ, thiết kế |
| Sau deploy | Bug bounty, giám sát giao dịch bất thường, khả năng tạm dừng contract | Lỗi lọt qua mọi lớp trên |

Một danh sách kiểm tra ngắn trước khi deploy:

1. Mọi hàm thay đổi trạng thái đã có kiểm tra quyền phù hợp chưa?
2. Mọi lời gọi ra ngoài đã nằm sau phần cập nhật trạng thái chưa (CEI)? Hàm nhận/gửi tiền có `nonReentrant` chưa?
3. Mọi kết quả của `call`, `transfer` token đã được kiểm tra chưa?
4. Có vòng lặp nào trên mảng không giới hạn không?
5. Giá, số ngẫu nhiên, thời gian lấy từ đâu? Ai thao túng được?
6. Dùng thư viện đã kiểm toán (OpenZeppelin) thay vì tự viết chưa?
7. Test có bao phủ các trường hợp lỗi, có fuzz test chưa? Slither có cảnh báo gì?
8. Nếu có sự cố, có cách tạm dừng không? Ai giữ khóa quản trị, khóa đó được bảo vệ thế nào (ví đa chữ ký, ví phần cứng)?

Muốn luyện thêm, hai bộ thử thách miễn phí rất tốt: **Ethernaut** (của OpenZeppelin) và **Damn Vulnerable DeFi**. Mỗi bài là một contract có lỗ hổng, nhiệm vụ của bạn là khai thác nó.

#### Tóm tắt

- Contract không sửa được và giữ tiền thật: mọi lỗi đều đắt.
- Reentrancy: gọi ra ngoài trước khi cập nhật trạng thái. Sửa bằng Checks-Effects-Interactions và `nonReentrant`.
- Lỗi thường gặp nhất là thiếu kiểm tra quyền. Dùng `msg.sender`, không dùng `tx.origin`.
- Giá từ một sàn đơn lẻ, số ngẫu nhiên từ block, thứ tự giao dịch trong mempool đều có thể bị thao túng.
- Nhiều lớp phòng thủ: test, fuzz, invariant, Slither, kiểm toán, giám sát. Và an toàn khóa quản trị cũng quan trọng như code.

Contract đã viết, đã test, đã biết cách phòng thủ. Bài tiếp theo kết nối contract với **ứng dụng**: đọc dữ liệu, gửi giao dịch, và theo dõi event bằng JavaScript.
