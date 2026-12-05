---
layout: post
title:  "317. Design Pattern với Ruby (Bài 7: Facade)."
date:   2026-12-05 17:06:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Facade** đặt một "mặt tiền" đơn giản trước một hệ thống con phức tạp. Người dùng chỉ gọi một method, facade lo gọi đúng các object bên trong theo đúng thứ tự. Giống quầy lễ tân khách sạn: bạn chỉ nói "cho tôi một phòng", lễ tân tự lo kiểm tra phòng trống, thu tiền, báo bộ phận dọn phòng, đưa chìa khóa.

#### Vấn đề

Đặt hàng trong shop đụng tới năm hệ thống: kho, thanh toán, hóa đơn, giao vận, email. Mỗi cái có API riêng:

```ruby
class Inventory
  def initialize(stock) = @stock = stock

  def reserve(items)
    missing = items.reject { |sku, qty| @stock.fetch(sku, 0) >= qty }
    raise ArgumentError, "hết hàng: #{missing.keys.join(', ')}" if missing.any?

    items.each { |sku, qty| @stock[sku] -= qty }
    puts "  [kho] giữ #{items}"
  end

  def release(items)
    items.each { |sku, qty| @stock[sku] += qty }
    puts "  [kho] trả lại #{items}"
  end
end

class Payments
  def charge(amount, card)
    raise ArgumentError, "thẻ bị từ chối" if card == "4000-0000"

    puts "  [thanh toán] trừ #{amount} từ thẻ #{card}"
    "PAY-#{amount}"
  end

  def refund(payment_id) = puts("  [thanh toán] hoàn #{payment_id}")
end

class Invoices
  def create(order_id, amount) = puts("  [hóa đơn] xuất hóa đơn đơn #{order_id}: #{amount}")
end

class Shipping
  def book(order_id, address)
    puts "  [giao vận] đặt giao đơn #{order_id} tới #{address}"
    "VD#{order_id}"
  end
end

class Mailer
  def confirmation(email, order_id, tracking)
    puts "  [email] gửi #{email}: đơn #{order_id}, mã vận đơn #{tracking}"
  end
end
```

Nếu controller tự điều phối, nó phải biết hết: gọi kho trước, trừ tiền sau; nếu trừ tiền lỗi thì trả hàng về kho; tính tổng tiền thế nào; mã vận đơn lấy ở đâu để đưa vào email. Rồi khi app mobile cũng cần đặt hàng qua API, toàn bộ thứ tự đó bị copy sang controller thứ hai. Một ngày ai đó sửa thứ tự ở một chỗ mà quên chỗ kia.

#### Ý tưởng

Gom toàn bộ quy trình vào một class, **facade**, đưa ra một method có tên theo nghiệp vụ: <mark>place</mark>. Controller web, controller API, rake task... chỉ gọi facade.

![Sơ đồ class của Facade]({{ site.baseurl }}/assets/images/post_317/facade-uml.svg)

#### Cài đặt

```ruby
OrderResult = Data.define(:ok, :order_id, :tracking, :error)

class PlaceOrder
  PRICES = { "PHO" => 55_000, "TRA_DA" => 5_000 }.freeze

  def initialize(inventory:, payments: Payments.new, invoices: Invoices.new,
                 shipping: Shipping.new, mailer: Mailer.new)
    @inventory = inventory
    @payments = payments
    @invoices = invoices
    @shipping = shipping
    @mailer = mailer
  end

  def call(order_id:, items:, card:, address:, email:)
    total = items.sum { |sku, qty| PRICES.fetch(sku) * qty }

    @inventory.reserve(items)
    begin
      payment = @payments.charge(total, card)
    rescue ArgumentError
      @inventory.release(items) # trừ tiền lỗi: trả hàng về kho
      raise
    end

    @invoices.create(order_id, total)
    tracking = @shipping.book(order_id, address)
    @mailer.confirmation(email, order_id, tracking)
    OrderResult.new(ok: true, order_id:, tracking:, error: nil)
  rescue ArgumentError => e
    OrderResult.new(ok: false, order_id:, tracking: nil, error: e.message)
  end
end

inventory = Inventory.new({ "PHO" => 10, "TRA_DA" => 50 })
place_order = PlaceOrder.new(inventory: inventory)

puts "Đơn 1:"
p place_order.call(order_id: 1, items: { "PHO" => 2, "TRA_DA" => 2 },
                   card: "4111-1111", address: "12 Lê Lợi, Q1", email: "an@example.com")

puts "Đơn 2:"
p place_order.call(order_id: 2, items: { "PHO" => 1 },
                   card: "4000-0000", address: "3 Hai Bà Trưng", email: "binh@example.com")

puts "Đơn 3:"
p place_order.call(order_id: 3, items: { "PHO" => 20 },
                   card: "4111-1111", address: "8 Pasteur", email: "chi@example.com")
```
```
Đơn 1:
  [kho] giữ {"PHO" => 2, "TRA_DA" => 2}
  [thanh toán] trừ 120000 từ thẻ 4111-1111
  [hóa đơn] xuất hóa đơn đơn 1: 120000
  [giao vận] đặt giao đơn 1 tới 12 Lê Lợi, Q1
  [email] gửi an@example.com: đơn 1, mã vận đơn VD1
#<data OrderResult ok=true, order_id=1, tracking="VD1", error=nil>
Đơn 2:
  [kho] giữ {"PHO" => 1}
  [kho] trả lại {"PHO" => 1}
#<data OrderResult ok=false, order_id=2, tracking=nil, error="thẻ bị từ chối">
Đơn 3:
#<data OrderResult ok=false, order_id=3, tracking=nil, error="hết hàng: PHO">
```

Giờ controller chỉ còn vài dòng:

```rb
class OrdersController < ApplicationController
  def create
    result = PlaceOrder.new(inventory: Inventory.current).call(**order_params)
    if result.ok
      redirect_to order_path(result.order_id), notice: "Đặt hàng thành công"
    else
      flash.now[:alert] = result.error
      render :new, status: :unprocessable_entity
    end
  end
end
```

Ba điểm đáng chú ý trong <mark>PlaceOrder</mark>:
- **Facade không tự làm nghiệp vụ của các hệ thống con.** Nó không trừ kho, không gọi ngân hàng, chỉ điều phối. Logic từng phần vẫn nằm ở <mark>Inventory</mark>, <mark>Payments</mark>...
- **Các hệ thống con được truyền vào** (có giá trị mặc định), nên test facade bằng object giả rất dễ.
- **Facade không khóa cửa sau.** Trang quản trị muốn hoàn tiền thủ công vẫn gọi thẳng <mark>Payments#refund</mark> được. Facade là lối đi tắt cho việc phổ biến, không phải bức tường.

#### Facade và Service Object

Trong cộng đồng Rails, class như <mark>PlaceOrder</mark> thường được gọi là **service object**: một class, một method <mark>call</mark>, đại diện cho một nghiệp vụ. Phần lớn service object chính là facade trước nhiều model và API. Vài quy ước hay gặp:
- Đặt tên bằng động từ: <mark>PlaceOrder</mark>, <mark>RefundPayment</mark>, <mark>ImportProducts</mark>.
- Trả về một object kết quả (như <mark>OrderResult</mark>) thay vì <mark>true</mark>/<mark>false</mark>, để bên gọi biết lý do thất bại.
- Bọc trong <mark>ActiveRecord::Base.transaction</mark> khi cần nhiều thao tác database thành công hoặc thất bại cùng nhau.

#### Facade có sẵn trong Ruby

Thư viện chuẩn có rất nhiều method "một dòng" là facade trước API nhiều bước:

| Facade | Đằng sau nó |
|---|---|
| <mark>File.read(path)</mark> | mở file, đọc toàn bộ, đóng file kể cả khi lỗi |
| <mark>Net::HTTP.get(URI(url))</mark> | tạo kết nối, bật SSL nếu cần, gửi request, đọc body, đóng kết nối |
| <mark>FileUtils.mkdir_p</mark> | kiểm tra từng cấp thư mục, tạo những cấp còn thiếu |
| <mark>Open3.capture2e(cmd)</mark> | tạo process, nối pipe, đọc stdout và stderr, đợi process kết thúc |
| <mark>JSON.parse</mark> / <mark>JSON.generate</mark> | parser, generator, các tùy chọn cấu hình |

So sánh hai cách đọc file để thấy giá trị của facade:

```ruby
File.write("ghi-chu.txt", "Mua rau\nĐón con\n")

# không có facade
file = File.open("ghi-chu.txt")
begin
  content = file.read
ensure
  file.close
end
puts content.lines.size

# có facade
puts File.read("ghi-chu.txt").lines.size
```
```
2
2
```

Trong Rails, <mark>ActiveStorage</mark> là facade lớn trước việc upload, lưu metadata, tạo biến thể ảnh; <mark>ActionMailer</mark> với <mark>deliver_later</mark> là facade trước việc dựng email, xếp job và gửi SMTP.

#### Cạm bẫy: facade thành "God object"

Facade dễ phình to: hôm nay thêm <mark>place_order</mark>, mai thêm <mark>cancel_order</mark>, <mark>refund</mark>, <mark>reorder</mark>, <mark>export_invoices</mark>... cho tới khi một class <mark>OrderFacade</mark> biết mọi thứ trong hệ thống. Cách phòng:
- Mỗi facade một nghiệp vụ (đúng kiểu service object), thay vì một facade cho cả miền.
- Khi facade bắt đầu có <mark>if</mark> về quy tắc nghiệp vụ, hãy chuyển quy tắc đó về model hoặc hệ thống con tương ứng.

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Một quy trình đụng nhiều hệ thống con, được gọi từ nhiều nơi | Quy trình chỉ gọi đúng một object: facade chỉ là một lớp gọi qua thừa |
| Muốn đổi thứ tự/hệ thống con mà không sửa nơi gọi | Dùng facade để giấu một thiết kế tệ thay vì sửa nó |
| Cần một điểm duy nhất để bọc transaction, đo thời gian, log | Facade bắt đầu chứa quy tắc nghiệp vụ |

#### Tóm tắt

- Facade = một interface đơn giản, đặt tên theo nghiệp vụ, đứng trước nhiều object phức tạp.
- Facade điều phối, không làm thay; hệ thống con vẫn dùng trực tiếp được khi cần.
- Service object trong Rails phần lớn là facade.
- Coi chừng facade phình thành God object: mỗi facade một nghiệp vụ.

Bài tiếp theo: **Proxy**, một object đứng thay cho object thật để trì hoãn, kiểm quyền hoặc cache.
