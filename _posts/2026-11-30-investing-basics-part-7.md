---
layout: post
title:  "216. Đầu tư cho người mới (Bài 7: Lãi kép, rủi ro & đa dạng hóa)."
date:   2026-11-30 00:26:00 +0700
author: thach
categories: [Finance]
tags: [Investing, Economics]
image: assets/images/post_216/investing-compound.png
series: investing-basics
---
Nếu phải tóm cả series vào một bài, thì là bài này. Ba ý tưởng **lãi kép**, **rủi ro** và **đa dạng hóa** quan trọng hơn việc chọn đúng cổ phiếu nào.

> Ghi chép để học, không phải lời khuyên đầu tư. Các con số lợi nhuận trong bài là giả định để minh họa, thị trường thật không tăng đều như vậy.

#### Lãi kép: lãi đẻ ra lãi
**Lãi đơn**: chỉ có tiền gốc sinh lãi. **Lãi kép**: tiền lãi được giữ lại và sinh lãi tiếp.

100 triệu, lời giả định đều đặn mỗi năm, không rút ra:

| Sau | 7%/năm | 12%/năm |
|---|---|---|
| 10 năm | 197 triệu | 311 triệu |
| 20 năm | 387 triệu | 965 triệu |
| 30 năm | 761 triệu | khoảng 3 tỷ |

Hai điều rút ra:
1. **Thời gian** là yếu tố mạnh nhất: 20 năm cuối của 30 năm làm ra phần lớn số tiền.
2. Chênh lệch vài % mỗi năm, sau 30 năm thành chênh lệch gấp nhiều lần.

**Quy tắc 72**: lấy 72 chia cho lãi suất %/năm, ra số năm để tiền **gấp đôi**.
```txt
Lời 6%/năm  → 72 / 6  = 12 năm gấp đôi
Lời 12%/năm → 72 / 12 = 6 năm gấp đôi
Lạm phát 4%/năm → 72 / 4 = 18 năm thì giá cả gấp đôi
```

#### Bắt đầu sớm quan trọng hơn bắt đầu nhiều
Hai người, mỗi tháng bỏ ra 3 triệu, giả định lời 7%/năm, tới năm 55 tuổi:
```txt
An bắt đầu năm 25 tuổi (30 năm): góp 1,08 tỷ → có khoảng 3,66 tỷ
Bình bắt đầu năm 35 tuổi (20 năm): góp 720 triệu → có khoảng 1,56 tỷ
```
An chỉ góp nhiều hơn 360 triệu, nhưng cuối cùng có nhiều hơn khoảng 2,1 tỷ. Mười năm đầu của An là mười năm "lãi kép" quý nhất.

#### DCA: đầu tư đều đặn mỗi tháng
**DCA** (Dollar-Cost Averaging, bình quân giá) là mỗi tháng mua một số tiền cố định, bất kể giá lên hay xuống.

Ví dụ mỗi tháng mua 3 triệu chứng chỉ quỹ:

| Tháng | Giá mỗi CCQ | Số CCQ mua được |
|---|---|---|
| 1 | 15.000đ | 200 |
| 2 | 12.000đ (thị trường giảm) | 250 |
| 3 | 10.000đ (giảm tiếp) | 300 |
| 4 | 15.000đ (hồi phục) | 200 |
| **Tổng** | | **950 CCQ, tốn 12 triệu** |

Giá vốn bình quân = 12.000.000 / 950 ≈ **12.632đ**, thấp hơn giá trung bình đơn giản của 4 tháng (13.000đ). Lúc giá giảm, cùng số tiền mua được nhiều hơn. Tháng 4 giá về lại 15.000đ, tài khoản đã lời khoảng 19%.

Ưu điểm lớn nhất của DCA không phải toán học, mà là **tâm lý**: không cần đoán đỉnh đáy, thị trường giảm thì "được mua rẻ", không hoảng.

#### Rủi ro là gì
Rủi ro không chỉ là "lỗ", mà là **kết quả có thể khác xa điều mình mong đợi**. Có vài loại:
- **Rủi ro thị trường**: cả thị trường giảm (như năm 2022), cổ phiếu tốt cũng giảm theo.
- **Rủi ro doanh nghiệp**: riêng doanh nghiệp đó gặp chuyện (gian lận, mất khách hàng lớn, lãnh đạo bị bắt).
- **Rủi ro thanh khoản**: cần tiền mà không bán được, hoặc phải bán rẻ.
- **Rủi ro lạm phát**: tiền "an toàn" trong két vẫn mất giá dần.

**Lỗ rồi gỡ khó hơn mình nghĩ**:

| Lỗ | Cần lời bao nhiêu để về lại vốn |
|---|---|
| 10% | 11% |
| 30% | 43% |
| 50% | **100%** |
| 80% | **400%** |

Đây là lý do việc **tránh lỗ nặng** quan trọng hơn việc tìm cổ phiếu tăng mạnh.

#### Đa dạng hóa: đừng bỏ hết trứng vào một giỏ
Nếu dồn hết tiền vào 1 cổ phiếu và doanh nghiệp đó phá sản, mất 100%. Nếu chia đều cho 20 cổ phiếu và một cái phá sản, chỉ mất 5%.

Đa dạng hóa theo nhiều chiều:
- **Nhiều doanh nghiệp** trong một kênh (hoặc mua quỹ, ETF là có sẵn).
- **Nhiều ngành**: ngân hàng, bán lẻ, công nghệ, tiêu dùng... Năm bất động sản khó khăn thì ngành khác có thể vẫn ổn.
- **Nhiều kênh**: cổ phiếu, trái phiếu, tiết kiệm, vàng. Chúng thường không cùng lên xuống một lúc.
- **Nhiều thời điểm**: mua dần (DCA) thay vì mua hết một lần.

Đa dạng hóa không làm mình giàu nhanh, nhưng giúp mình **không bị loại khỏi cuộc chơi** sau một lần sai.

#### Phân bổ tài sản: chia tiền thế nào
**Phân bổ tài sản** là quyết định bao nhiêu % vào mỗi kênh. Nó phụ thuộc vào:
- **Mục tiêu và thời gian**: tiền cần trong 1-2 năm (mua xe, đám cưới) không nên để vào cổ phiếu. Tiền cho 15-20 năm sau thì chịu được biến động hơn.
- **Khả năng chịu đựng**: nếu tài khoản giảm 30% mà mất ngủ, muốn bán hết, thì tỷ lệ cổ phiếu đang quá cao so với mình.
- **Tuổi và thu nhập**: thu nhập ổn định, còn trẻ thường chịu rủi ro được nhiều hơn.

Một cách nghĩ đơn giản là chia tiền theo "xô" mục đích:
```txt
Xô 1 - Dự phòng (3-6 tháng chi tiêu) : tiết kiệm, rút được ngay
Xô 2 - Mục tiêu 1-5 năm              : tiết kiệm có kỳ hạn, quỹ trái phiếu
Xô 3 - Dài hạn trên 5 năm            : quỹ cổ phiếu, ETF, cổ phiếu
```
Tỷ lệ cụ thể là chuyện của mỗi người. Điều quan trọng là **có kế hoạch trước** và đều đặn xem lại (ví dụ mỗi năm một lần), không thay đổi theo tin tức mỗi ngày.

#### Ví dụ thật: hai cách đi qua năm 2022
Hai người cùng có 200 triệu đầu năm 2022, khi VN-Index khoảng 1.500 điểm:
- **Người thứ nhất** dồn hết vào vài cổ phiếu bất động sản đang "hot", còn vay thêm (margin). Cuối năm thị trường giảm hơn 40%, các mã đó giảm sâu hơn nhiều, bị công ty chứng khoán bán giải chấp. Mất phần lớn số tiền và rời thị trường.
- **Người thứ hai** để 50 triệu dự phòng và tiết kiệm, mỗi tháng mua đều một quỹ cổ phiếu. Cuối năm tài khoản cũng âm, nhưng các tháng cuối năm mua được giá rất rẻ, không phải bán gì vì không cần tiền gấp. Khi thị trường hồi phục những năm sau, phần mua rẻ đó lời nhiều nhất.

Cùng một thị trường, kết quả khác nhau hoàn toàn vì **cách quản lý rủi ro**, không phải vì ai đoán giỏi hơn.

#### Tóm tắt
- Lãi kép cần **thời gian**, nên bắt đầu sớm, dù số tiền nhỏ.
- DCA giúp đầu tư đều đặn mà không cần đoán đỉnh đáy.
- Lỗ 50% cần lời 100% mới gỡ lại, nên tránh lỗ nặng là ưu tiên.
- Đa dạng hóa và phân bổ tài sản giúp sống sót qua những năm xấu.

Bài tiếp theo: **tâm lý, bong bóng và những cái bẫy** mà người mới hay gặp.
