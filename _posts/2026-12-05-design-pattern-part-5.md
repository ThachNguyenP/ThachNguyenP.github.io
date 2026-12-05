---
layout: post
title:  "315. Design Pattern với Ruby (Bài 5: Adapter)."
date:   2026-12-05 17:04:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Adapter** bọc một object có interface "lạ" để nó trông giống interface mà code của bạn đang chờ. Giống cục chuyển đầu cắm khi mang laptop đi nước ngoài: ổ điện không đổi, laptop không đổi, chỉ thêm một cục nhỏ ở giữa. Đây là pattern mở đầu nhóm **Structural**, nhóm nói về cách ghép các object lại với nhau.

#### Vấn đề

Shop tích hợp hai cổng thanh toán. Mỗi cổng có SDK riêng, API khác hẳn nhau, và ta không sửa được code của SDK. (Hai SDK dưới đây là hư cấu, rút gọn cho dễ đọc.)

```ruby
# SDK của ví ZenPay: tham số keyword, trả về Hash, resultCode 0 là thành công
class ZenPayClient
  def create_payment(partner_code:, amount:, order_info:)
    ok = amount.positive?
    { "resultCode" => ok ? 0 : 1006, "transId" => ok ? "ZEN-#{order_info}" : nil }
  end
end

# SDK của ngân hàng OldBank: số tiền tính theo đơn vị 1/100, trả về chuỗi "MÃ|THAM_CHIẾU"
class OldBankGateway
  def pay(amount_x100, reference)
    amount_x100.positive? ? "00|OB#{reference}" : "51|"
  end
end
```

Code thanh toán viết thẳng vào hai SDK:

```ruby
class MessyCheckout
  def initialize(client) = @client = client

  def pay(order)
    if @client.is_a?(ZenPayClient)
      res = @client.create_payment(partner_code: "SHOP01", amount: order[:total], order_info: "ORDER-#{order[:id]}")
      ok = res["resultCode"].zero?
    elsif @client.is_a?(OldBankGateway)
      code, _ref = @client.pay(order[:total] * 100, order[:id]).split("|")
      ok = code == "00"
    end
    ok ? "Đã thanh toán đơn #{order[:id]}" : "Thanh toán đơn #{order[:id]} thất bại"
  end
end

puts MessyCheckout.new(OldBankGateway.new).pay({ id: 42, total: 150_000 })
```
```
Đã thanh toán đơn 42
```

Mọi chi tiết của từng SDK (đơn vị tiền, mã lỗi, định dạng kết quả) lọt vào giữa logic thanh toán. Thêm cổng thứ ba là thêm một nhánh <mark>elsif</mark>. Test <mark>MessyCheckout</mark> phải dựng đủ cả hai SDK. Và khi ngân hàng ra SDK phiên bản mới, đổi tên method, ta phải sửa code thanh toán của chính mình.

#### Ý tưởng

Tự định nghĩa interface **mình muốn** (ở đây: <mark>charge(amount, order_id)</mark> trả về một kết quả thống nhất). Với mỗi SDK, viết một class nhỏ, **adapter**, hiện thực interface đó bằng cách gọi sang SDK bên trong. Code thanh toán chỉ biết interface của mình, không biết SDK nào tồn tại.

![Sơ đồ class của Adapter]({{ site.baseurl }}/assets/images/post_315/adapter-uml.svg)

Bốn vai:
- **Client**: code của ta (<mark>Checkout</mark>).
- **Target**: interface client chờ đợi (<mark>charge</mark>).
- **Adaptee**: thứ có sẵn nhưng không khớp (<mark>ZenPayClient</mark>, <mark>OldBankGateway</mark>).
- **Adapter**: lớp chuyển đổi ở giữa.

#### Cài đặt

```ruby
PaymentResult = Data.define(:ok, :transaction_id) do
  alias_method :ok?, :ok
end

class ZenPayAdapter
  def initialize(client = ZenPayClient.new, partner_code: "SHOP01")
    @client = client
    @partner_code = partner_code
  end

  def charge(amount, order_id)
    res = @client.create_payment(partner_code: @partner_code, amount: amount, order_info: "ORDER-#{order_id}")
    PaymentResult.new(ok: res["resultCode"].zero?, transaction_id: res["transId"])
  end
end

class OldBankAdapter
  def initialize(gateway = OldBankGateway.new) = @gateway = gateway

  def charge(amount, order_id)
    code, ref = @gateway.pay(amount * 100, order_id).split("|")
    PaymentResult.new(ok: code == "00", transaction_id: ref)
  end
end

class Checkout
  def initialize(gateway) = @gateway = gateway

  def pay(order)
    result = @gateway.charge(order[:total], order[:id])
    if result.ok?
      "Đã thanh toán đơn #{order[:id]}, mã giao dịch #{result.transaction_id}"
    else
      "Thanh toán đơn #{order[:id]} thất bại"
    end
  end
end

order = { id: 42, total: 150_000 }
puts Checkout.new(ZenPayAdapter.new).pay(order)
puts Checkout.new(OldBankAdapter.new).pay(order)
puts Checkout.new(OldBankAdapter.new).pay({ id: 43, total: 0 })
```
```
Đã thanh toán đơn 42, mã giao dịch ZEN-ORDER-42
Đã thanh toán đơn 42, mã giao dịch OB42
Thanh toán đơn 43 thất bại
```

Những gì đã thay đổi:
- Mọi chuyện "×100", "<mark>00</mark> là thành công", "tách chuỗi bằng <mark>|</mark>" nằm gọn trong <mark>OldBankAdapter</mark>. SDK đổi thì chỉ sửa adapter.
- <mark>Checkout</mark> không còn <mark>is_a?</mark>. Thêm cổng mới là thêm một adapter, không sửa <mark>Checkout</mark>.
- Test <mark>Checkout</mark> chỉ cần một object giả có method <mark>charge</mark>:

```ruby
class FakeGateway
  def charge(_amount, order_id) = PaymentResult.new(ok: true, transaction_id: "TEST-#{order_id}")
end

puts Checkout.new(FakeGateway.new).pay({ id: 1, total: 10 })
```
```
Đã thanh toán đơn 1, mã giao dịch TEST-1
```

#### Object adapter và class adapter

Cách trên là **object adapter**: adapter *chứa* adaptee (composition). GoF còn mô tả **class adapter**: adapter *kế thừa* adaptee và thêm method của target.

```rb
class OldBankClassAdapter < OldBankGateway
  def charge(amount, order_id)
    code, ref = pay(amount * 100, order_id).split("|")
    PaymentResult.new(ok: code == "00", transaction_id: ref)
  end
end
```

Ngắn hơn một chút, nhưng adapter giờ lộ ra cả <mark>pay</mark> của SDK (client có thể vô tình gọi thẳng), và gắn chặt vào một class cụ thể nên không truyền được object giả vào để test. Trong Ruby gần như luôn chọn object adapter.

#### Adapter vào interface của chính Ruby

Một dạng adapter rất "Ruby" là làm cho object của mình khớp với **giao thức của ngôn ngữ**. Ví dụ API sản phẩm chỉ trả dữ liệu theo trang. Bọc nó lại, hiện thực method <mark>each</mark> và <mark>include Enumerable</mark>, là có ngay <mark>map</mark>, <mark>select</mark>, <mark>first</mark>, <mark>sum</mark>... hơn 50 method:

```ruby
class ProductApi
  PAGES = [
    [{ name: "Phở bò", price: 55_000 }, { name: "Bánh mì", price: 25_000 }],
    [{ name: "Bún chả", price: 45_000 }, { name: "Cà phê sữa", price: 29_000 }],
    [{ name: "Cơm tấm", price: 50_000 }]
  ].freeze

  attr_reader :calls

  def initialize = @calls = 0

  def fetch_page(number)
    @calls += 1
    PAGES.fetch(number - 1, [])
  end
end

class ProductCatalog
  include Enumerable

  def initialize(api) = @api = api

  def each
    page = 1
    loop do
      items = @api.fetch_page(page)
      break if items.empty?

      items.each { |item| yield item }
      page += 1
    end
  end
end

api = ProductApi.new
catalog = ProductCatalog.new(api)

p catalog.select { |p| p[:price] < 30_000 }.map { |p| p[:name] }
puts catalog.sum { |p| p[:price] }

api2 = ProductApi.new
p ProductCatalog.new(api2).first(3).map { |p| p[:name] }
puts "Số lần gọi API: #{api2.calls}"
```
```
["Bánh mì", "Cà phê sữa"]
204000
["Phở bò", "Bánh mì", "Bún chả"]
Số lần gọi API: 2
```

<mark>first(3)</mark> dừng ngay khi đủ 3 phần tử nên chỉ gọi API hai lần, không tải trang thứ ba. Các giao thức tương tự: <mark>each</mark> + <mark>Enumerable</mark>, <mark><=></mark> + <mark>Comparable</mark>, <mark>to_s</mark>, <mark>to_proc</mark>, <mark>call</mark>, <mark>to_h</mark>...

#### Adapter trong Ruby và Rails

Rails dùng Adapter ở khắp nơi để code ứng dụng không phụ thuộc vào hạ tầng cụ thể:

| Thành phần | Interface chung | Các adapter |
|---|---|---|
| ActiveRecord | <mark>execute</mark>, <mark>select_all</mark>, <mark>quote</mark>... | PostgreSQL, MySQL, SQLite |
| Active Job | <mark>enqueue</mark>, <mark>enqueue_at</mark> | Sidekiq, Solid Queue, GoodJob, Async |
| Active Storage | <mark>upload</mark>, <mark>download</mark>, <mark>url</mark> | Disk, S3, GCS |
| Action Cable | <mark>broadcast</mark>, <mark>subscribe</mark> | Redis, PostgreSQL, Solid Cable |
| Faraday (gem HTTP) | <mark>get</mark>, <mark>post</mark> | Net::HTTP, Typhoeus, httpx |

Vì vậy đổi từ Sidekiq sang Solid Queue chỉ là sửa một dòng cấu hình, job của bạn giữ nguyên.

#### Adapter khác Facade, Decorator, Proxy thế nào

Bốn pattern này đều "bọc" một object khác nên rất dễ lẫn. Khác nhau ở **mục đích**:

| Pattern | Bọc để | Interface bên ngoài |
|---|---|---|
| Adapter | Đổi interface cho khớp | **Khác** interface của object bên trong |
| Decorator (bài 6) | Thêm hành vi | **Giống** object bên trong |
| Facade (bài 7) | Đơn giản hóa cả một hệ thống con | Mới, gọn hơn |
| Proxy (bài 8) | Kiểm soát truy cập | **Giống** object bên trong |

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Tích hợp thư viện, API bên thứ ba mà bạn không sửa được | Code của chính bạn: sửa trực tiếp cho khớp thường đơn giản hơn |
| Muốn thay được nhà cung cấp mà không đụng tới logic nghiệp vụ | Bọc "phòng khi sau này đổi" một thư viện chưa từng có ý định đổi |
| Cần object giả để test phần code gọi ra ngoài | Adapter bắt đầu chứa logic nghiệp vụ: nó chỉ nên chuyển đổi |

#### Tóm tắt

- Adapter = định nghĩa interface mình muốn, rồi viết lớp chuyển đổi cho từng thứ không khớp.
- Ưu tiên object adapter (chứa) hơn class adapter (kế thừa).
- Hiện thực <mark>each</mark>, <mark><=></mark>... là cách adapt object vào giao thức của Ruby.
- Adapter chỉ chuyển đổi, không thêm nghiệp vụ.

Bài tiếp theo: **Decorator**, bọc một object để thêm hành vi mà không đổi interface.
