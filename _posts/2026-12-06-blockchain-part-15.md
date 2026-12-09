---
layout: post
title:  "355. Blockchain từ khái niệm tới thực hành (Bài 15: Blockchain ngoài đời thực và tổng kết)."
date:   2026-12-06 14:14:00 +0700
author: thach
categories: [Coding, Blockchain]
tags: [Blockchain, Ethereum]
image: assets/images/post_341/blockchain.jpg
series: blockchain
---
Mười bốn bài vừa qua đi từ hàm băm tới một dApp có ví. Bài cuối bước ra khỏi phòng thí nghiệm, trả lời ba câu hỏi: những giới hạn đã gặp (chậm, đắt, không biết gì về thế giới bên ngoài) được khắc phục thế nào; blockchain đang thực sự được dùng vào việc gì; và làm sao quyết định dự án của bạn có nên dùng nó hay không.

#### Bộ ba bất khả thi

Có một nhận xét nổi tiếng trong giới blockchain, gọi là **bộ ba bất khả thi** (scalability trilemma): một blockchain khó đạt cùng lúc cả ba điều:

- **Phi tập trung**: người bình thường chạy được node trên máy bình thường.
- **An toàn**: tấn công tốn kém khổng lồ.
- **Mở rộng**: xử lý được nhiều giao dịch, phí thấp.

Muốn nhanh hơn, cách dễ nhất là block to hơn, ra nhanh hơn. Nhưng block to thì node cần máy mạnh, ít người chạy được, mạng tập trung hơn. Bitcoin và Ethereum chọn ưu tiên hai điều đầu, chấp nhận lớp chính (Layer 1) chậm và đắt. Phần mở rộng được đẩy lên **lớp trên**.

#### Layer 2 và rollup

Ý tưởng của **rollup**: thực thi giao dịch **bên ngoài** Ethereum, rồi gom hàng nghìn giao dịch lại, đăng **dữ liệu nén** và **kết quả** lên Ethereum. Ethereum không chạy lại từng giao dịch, nó chỉ lưu dữ liệu và kiểm tra kết quả theo một trong hai cách:

![Rollup: người dùng gửi giao dịch cho sequencer trên Layer 2, sequencer gom lô đăng lên Ethereum kèm bằng chứng gian lận hoặc bằng chứng hợp lệ]({{ site.baseurl }}/assets/images/post_355/layer-2.svg)

| | Optimistic rollup | ZK rollup |
|---|---|---|
| Cách chứng minh kết quả đúng | Mặc định tin là đúng. Trong khoảng 7 ngày, ai thấy sai thì nộp **bằng chứng gian lận** | Mỗi lô kèm **bằng chứng hợp lệ** (zero-knowledge proof), toán học đảm bảo kết quả đúng |
| Rút tiền về Ethereum | Chờ hết thời gian thách thức (khoảng 7 ngày), trừ khi dùng dịch vụ rút nhanh | Nhanh, ngay khi bằng chứng được kiểm tra |
| Độ phức tạp | Đơn giản hơn, tương thích EVM tốt | Tạo bằng chứng tốn nhiều tính toán, kỹ thuật phức tạp hơn |
| Ví dụ | Arbitrum, Optimism, Base | zkSync, Starknet, Scroll, Linea |

Vì dữ liệu được đăng lên Ethereum, kể cả khi đơn vị vận hành rollup biến mất, người dùng vẫn tự khôi phục được trạng thái và rút tiền về. Đó là điểm khác biệt giữa rollup và một chain riêng: rollup **thừa hưởng bảo mật** của Ethereum.

Bản nâng cấp Dencun (3/2024, EIP-4844) thêm một loại dữ liệu rẻ dành riêng cho rollup, gọi là **blob**, khiến phí trên các Layer 2 giảm mạnh, thường chỉ còn vài phần nghìn tới vài cent USD mỗi giao dịch. Ngày nay phần lớn hoạt động của người dùng trong hệ sinh thái Ethereum diễn ra trên Layer 2.

Với developer, tin tốt là: các rollup lớn **tương thích EVM**. Contract Crowdfund của bài 14 deploy lên Arbitrum hay Base bằng đúng lệnh `forge script`, chỉ đổi RPC URL. Trang web chỉ đổi `sepolia` thành `baseSepolia` hay `arbitrumSepolia`.

Một điều cần biết: hầu hết rollup hiện nay có **một sequencer** duy nhất do đội ngũ dự án vận hành, quyết định thứ tự giao dịch. Sequencer không thể lấy tiền của bạn (vì kết quả bị kiểm tra trên Ethereum), nhưng có thể tạm thời từ chối giao dịch hoặc ngừng hoạt động. Phi tập trung hóa sequencer là việc đang được làm.

#### Cầu nối: phần nguy hiểm nhất

Có hàng chục chain và Layer 2, tài sản thì nằm rải rác. **Cầu nối** (bridge) chuyển tài sản giữa chúng, phổ biến nhất theo kiểu **khóa và đúc**:

1. Bạn gửi 1 ETH vào contract cầu trên chain A. Contract **khóa** nó.
2. Một hệ thống nào đó xác nhận việc khóa và báo cho chain B.
3. Contract trên chain B **đúc** (mint) 1 "ETH bọc" cho bạn.

Toàn bộ an toàn nằm ở bước 2: **ai xác nhận, và có tin được không?** Nếu là một nhóm 9 người ký, chiếm 5 khóa là đúc được token không có gì bảo chứng, hoặc rút sạch tài sản đang khóa. Bảng ở bài 12 đã có Ronin và Wormhole, và cầu nối chiếm một phần rất lớn trong tổng thiệt hại của các vụ hack blockchain.

Cầu chính thức của rollup (canonical bridge) an toàn hơn vì xác nhận dựa trên chính cơ chế bằng chứng của rollup, nhưng chậm (rút từ optimistic rollup mất 7 ngày). Nguyên tắc thực tế: dùng cầu chính thức hoặc cầu có thiết kế xác minh mạnh, và đừng để số tiền lớn nằm lâu dưới dạng token bọc.

#### Oracle: đưa thế giới thật vào chain

Bài 9 đã nói EVM không gọi mạng được. Contract bảo hiểm chuyến bay cần biết máy bay có trễ không, contract cho vay cần biết giá ETH. Dữ liệu đó phải được ai đó **đưa lên chain bằng giao dịch**. Người đưa dữ liệu gọi là **oracle**.

Rủi ro thì rõ: contract chỉ an toàn bằng nguồn dữ liệu của nó. Oracle phổ biến nhất là **Chainlink**: một mạng các node độc lập lấy giá từ nhiều nguồn, tổng hợp, và cập nhật lên chain khi giá đổi đủ nhiều hoặc sau một khoảng thời gian. Contract đọc giá như sau:

```solidity
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface AggregatorV3Interface {
    function decimals() external view returns (uint8);
    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound);
}

contract PriceReader {
    AggregatorV3Interface public immutable feed;
    uint256 public constant MAX_AGE = 1 hours;

    error StalePrice();
    error InvalidPrice();

    constructor(AggregatorV3Interface feed_) {
        feed = feed_;
    }

    /// Giá ETH tính bằng USD, 8 chữ số thập phân (ví dụ 3000_00000000 = 3.000 USD)
    function ethUsd() public view returns (uint256) {
        (, int256 answer,, uint256 updatedAt,) = feed.latestRoundData();
        if (answer <= 0) revert InvalidPrice();
        if (block.timestamp - updatedAt > MAX_AGE) revert StalePrice();
        return uint256(answer);
    }
}
```

Địa chỉ `feed` cho từng cặp giá và từng mạng được Chainlink công bố trong tài liệu của họ. Hai kiểm tra trong `ethUsd` là bắt buộc: **giá phải dương** và **giá không quá cũ**. Nếu mạng oracle ngừng cập nhật (sự cố, chain nghẽn) mà contract vẫn dùng giá cũ, người khác sẽ khai thác chênh lệch giữa giá cũ và giá thật. Khoảng thời gian cho phép tùy từng feed, xem "heartbeat" của feed đó trong tài liệu.

Bài toán oracle còn sâu hơn chuyện giá: blockchain đảm bảo dữ liệu **không bị sửa sau khi ghi**, nhưng không đảm bảo dữ liệu **đúng lúc được ghi**. Hệ thống truy xuất nguồn gốc ghi "lô rau này là rau sạch" lên blockchain thì dòng chữ đó không ai sửa được, nhưng nếu người nhập liệu nói dối từ đầu, blockchain chỉ lưu giữ vĩnh viễn một lời nói dối. Giới blockchain gọi đó là "rác vào, rác ra".

#### Blockchain đang được dùng vào việc gì

Gạt sang một bên đầu cơ, đây là những ứng dụng có người dùng thật:

**Stablecoin và thanh toán.** Stablecoin như USDT, USDC là ERC-20 (và token trên nhiều chain khác) neo theo đô la Mỹ, với tổng giá trị lưu hành hàng trăm tỷ USD. Chúng được dùng cho chuyển tiền quốc tế (vài phút, phí thấp, chạy 24/7, kể cả cuối tuần), giữ giá trị ở những nước có tiền tệ mất giá, và làm "tiền mặt" trong các ứng dụng DeFi. Đây có lẽ là ứng dụng đạt mức chấp nhận rộng nhất của blockchain công khai tới nay. Đổi lại, người dùng phải tin công ty phát hành thực sự giữ đủ dự trữ.

**Tài chính phi tập trung (DeFi).** Sàn giao dịch, cho vay, phái sinh chạy hoàn toàn bằng smart contract. Ví dụ tiêu biểu là sàn tạo lập thị trường tự động (AMM) như Uniswap: thay cho sổ lệnh, một contract giữ hai loại token theo công thức `x × y = k`. Ai muốn đổi token A lấy B thì gửi A vào, lấy B ra sao cho tích hai lượng không đổi. Ai cũng có thể cung cấp thanh khoản và nhận phí. Ưu điểm là minh bạch và ai cũng tham gia được. Rủi ro là lỗi contract, thao túng oracle (bài 12) và các thiết kế kinh tế khó lường.

**Token hóa tài sản thật** (RWA, real-world assets). Chứng chỉ quỹ, trái phiếu chính phủ, vàng được biểu diễn dưới dạng token: giao dịch và thanh toán gần như tức thì, chia nhỏ được, chuyển nhượng 24/7. Từ năm 2024, một số quỹ quản lý tài sản lớn đã phát hành quỹ trái phiếu chính phủ Mỹ dạng token trên Ethereum. Phần pháp lý (ai thực sự sở hữu tài sản ngoài đời) vẫn do luật và tổ chức lưu ký đảm bảo, token chỉ là lớp ghi nhận.

**Danh tính và chứng chỉ số.** Bằng cấp, chứng chỉ khóa học, giấy phép được phát hành dưới dạng chứng chỉ có chữ ký số của đơn vị cấp. Người giữ tự trình ra, người kiểm tra xác minh chữ ký mà không cần gọi cho trường. Thường chỉ hash và trạng thái thu hồi nằm trên chain, dữ liệu cá nhân thì không.

**Vé, vật phẩm, tài sản số.** Vé sự kiện chống làm giả và kiểm soát giá bán lại (bài 11), vật phẩm game người chơi thực sự sở hữu và mang đi được.

**Blockchain liên minh trong doanh nghiệp.** Hyperledger Fabric và các nền tảng tương tự dùng trong thanh toán liên ngân hàng, tài trợ thương mại, chuỗi cung ứng, nơi nhiều tổ chức cần một sổ cái chung nhưng không muốn một bên nắm toàn quyền.

Và cũng nên thẳng thắn: rất nhiều dự án "blockchain" những năm 2017–2022 (chuỗi cung ứng, y tế, bỏ phiếu) đã dừng lại vì một database với quy trình kiểm toán tốt làm được việc tương tự, rẻ hơn, nhanh hơn. Trước khi làm dự án blockchain liên quan tới tài sản số ở Việt Nam hay bất kỳ đâu, hãy tìm hiểu kỹ quy định pháp luật hiện hành về tài sản số và thanh toán.

#### Có nên dùng blockchain?

Bài 1 đã đưa ra bốn câu hỏi. Sau 14 bài, ta có thể viết thành một danh sách kiểm tra cụ thể hơn:

| Câu hỏi | Nếu "không" |
|---|---|
| Có **nhiều bên** cùng ghi dữ liệu? | Một bên ghi thì dùng database |
| Các bên **không tin nhau**, và **không có bên thứ ba** mà tất cả cùng tin? | Có bên trung gian tin được thì để họ giữ database |
| Cần lịch sử **không sửa được**, ai cũng **kiểm tra** được? | Database có log kiểm toán là đủ |
| Luật chơi cần **tự động thực thi**, không ai can thiệp được? | Cần quyền đảo ngược, hoàn tiền, xử lý ngoại lệ thì blockchain công khai gây khó |
| Dữ liệu **công khai được**? | Dữ liệu nhạy cảm (sức khỏe, cá nhân) không đưa lên chain công khai, chỉ đưa hash |
| Dữ liệu đầu vào **đến từ chính chain** hoặc oracle đáng tin? | Dữ liệu từ thế giới thật do một người nhập thì blockchain không làm nó đúng hơn |
| Chấp nhận được **độ trễ, phí, và trách nhiệm giữ khóa**? | Người dùng phổ thông khó chấp nhận mất tiền vì mất khóa |

Càng nhiều câu "có", blockchain càng hợp lý. Rồi chọn loại: **công khai** khi người tham gia không biết trước và cần tính trung lập cao nhất; **Layer 2** khi cần phí thấp cho người dùng phổ thông; **liên minh** khi tất cả bên tham gia đã biết nhau và cần hiệu năng, riêng tư.

#### Nhìn lại series

| Phần | Bạn đã làm |
|---|---|
| Bài 1 | Hiểu blockchain giải bài toán gì và khi nào không cần nó |
| Bài 2–3 | Hash, cây Merkle, chữ ký số, địa chỉ, bằng Ruby thuần |
| Bài 4–6 | Block, chuỗi, Proof of Work, giao dịch có chữ ký, mempool, phí |
| Bài 7 | 3 node P2P tự đồng thuận, quan sát fork và reorg thật |
| Bài 8 | So sánh PoW, PoS, BFT, PoA |
| Bài 9 | Ethereum, EVM, gas, ABI, Foundry và anvil |
| Bài 10–11 | Solidity, test bằng Foundry, token ERC-20, NFT ERC-721 |
| Bài 12 | Tự tấn công reentrancy và vá, các lỗ hổng phổ biến |
| Bài 13 | Đọc, ghi, theo dõi contract bằng viem |
| Bài 14 | Dự án gây quỹ hoàn chỉnh: contract, test, deploy, web có ví |
| Bài 15 | Layer 2, cầu nối, oracle, ứng dụng thực tế, cách quyết định |

![Bản đồ series: ba phần Tự xây blockchain, Ethereum và smart contract, Thực tế]({{ site.baseurl }}/assets/images/post_341/ban-do-series.svg)

Nếu chỉ nhớ một điều từ series, hãy nhớ điều này: blockchain không phải phép màu, mà là **một tổ hợp khéo léo của những thứ đơn giản**: hash để phát hiện sửa đổi, chữ ký để chứng minh quyền, chuỗi để giữ thứ tự, và một luật đồng thuận để những người không tin nhau đi tới cùng một kết luận. Bạn đã tự tay viết từng thứ một.

#### Học tiếp ở đâu

- **Tài liệu gốc**: bài báo Bitcoin của Satoshi Nakamoto (9 trang, đọc được sau series này), tài liệu Solidity, Foundry Book, tài liệu của viem và OpenZeppelin.
- **Bảo mật**: luyện Ethernaut và Damn Vulnerable DeFi (bài 12), đọc báo cáo kiểm toán công khai của các công ty kiểm toán để thấy lỗi thật trông thế nào.
- **Mở rộng dự án**: làm các bài tập ở cuối bài 14, deploy lên một Layer 2 testnet, viết indexer cho event `Pledged`.
- **Đi sâu hơn**: Merkle Patricia Trie của Ethereum, zero-knowledge proof, cách Bitcoin script và Taproot hoạt động, thiết kế cơ chế kinh tế (tokenomics) và lý thuyết trò chơi đằng sau đồng thuận.

Cảm ơn bạn đã theo tới bài cuối cùng.
