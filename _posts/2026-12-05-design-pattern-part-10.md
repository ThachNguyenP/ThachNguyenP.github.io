---
layout: post
title:  "320. Design Pattern với Ruby (Bài 10: Strategy)."
date:   2026-12-05 17:09:00 +0700
author: thach
categories: [Coding]
tags: [Ruby, Design Pattern]
image: assets/images/post_311/design-patterns.jpg
series: design-patterns
---
**Strategy** tách một **thuật toán hay thay đổi** ra khỏi class dùng nó, đặt mỗi biến thể vào một object riêng có chung interface, rồi cho phép đổi object đó lúc chạy. Bài này mở đầu nhóm **Behavioral**, và Strategy có lẽ là pattern bạn sẽ dùng nhiều nhất, nhiều khi mà không biết: mỗi lần truyền block vào <mark>sort_by</mark> là bạn đang truyền một strategy.

#### Vấn đề

Phí giao hàng của shop tính theo phương thức khách chọn:

```ruby
Order = Data.define(:subtotal, :weight_kg, :inner_city)

class MessyCheckout
  def initialize(order, method) = (@order, @method = order, method)

  def shipping_fee
    case @method
    when :standard
      15_000 + 5_000 * [@order.weight_kg - 1, 0].max
    when :express
      raise ArgumentError, "hỏa tốc chỉ giao nội thành" unless @order.inner_city

      2 * (15_000 + 5_000 * [@order.weight_kg - 1, 0].max)
    when :pickup
      0
    end
  end

  def total = @order.subtotal + shipping_fee
end

puts MessyCheckout.new(Order.new(subtotal: 200_000, weight_kg: 3, inner_city: true), :express).total
```
```
250000
```

Rồi marketing muốn "miễn phí giao hàng cho đơn từ 500.000đ, nhưng chỉ với giao tiêu chuẩn", rồi "tháng này giảm 50% phí hỏa tốc", rồi thêm đối tác giao hàng mới với bảng giá riêng... Mỗi yêu cầu là một lần sửa cái <mark>case</mark>, và <mark>MessyCheckout</mark> (vốn chỉ nên lo tính tổng tiền) trở thành nơi chứa mọi quy tắc phí ship. Test cũng phải đi qua <mark>MessyCheckout</mark> dù chỉ muốn kiểm tra công thức phí.

#### Ý tưởng

Mỗi cách tính phí là một **strategy**: một object có method <mark>call(order)</mark> trả về phí. Class dùng nó (**context**, ở đây là <mark>Checkout</mark>) chỉ giữ một strategy và gọi <mark>call</mark>, không biết bên trong tính thế nào.

![Sơ đồ class của Strategy]({{ site.baseurl }}/assets/images/post_320/strategy-uml.svg)

Chọn tên method là <mark>call</mark> không phải ngẫu nhiên: lambda và <mark>Method</mark> object của Ruby cũng có <mark>call</mark>, nên chúng dùng làm strategy được luôn, như phần sau sẽ thấy.

#### Cài đặt

```ruby
class StandardShipping
  def call(order) = 15_000 + 5_000 * [order.weight_kg - 1, 0].max
end

class ExpressShipping
  def initialize(base: StandardShipping.new) = @base = base

  def call(order)
    raise ArgumentError, "hỏa tốc chỉ giao nội thành" unless order.inner_city

    2 * @base.call(order)
  end
end

class FreeShippingOver
  def initialize(threshold, otherwise)
    @threshold = threshold
    @otherwise = otherwise
  end

  def call(order) = order.subtotal >= @threshold ? 0 : @otherwise.call(order)
end

class Checkout
  attr_writer :shipping

  def initialize(order, shipping: StandardShipping.new)
    @order = order
    @shipping = shipping
  end

  def shipping_fee = @shipping.call(@order)
  def total = @order.subtotal + shipping_fee
end

small = Order.new(subtotal: 200_000, weight_kg: 3, inner_city: true)
big = Order.new(subtotal: 650_000, weight_kg: 3, inner_city: true)

promo = FreeShippingOver.new(500_000, StandardShipping.new)

puts Checkout.new(small).shipping_fee
puts Checkout.new(small, shipping: ExpressShipping.new).shipping_fee
puts Checkout.new(small, shipping: promo).shipping_fee
puts Checkout.new(big, shipping: promo).shipping_fee
```
```
25000
50000
25000
0
```

Để ý <mark>FreeShippingOver</mark> nhận một strategy khác làm phương án dự phòng, nên khuyến mãi "miễn phí từ 500k" ghép được với bất kỳ cách tính nào. <mark>ExpressShipping</mark> cũng dựng trên <mark>StandardShipping</mark>. Các strategy nhỏ ghép thành strategy lớn, không đụng tới <mark>Checkout</mark>.

Strategy đổi được **lúc chạy**, ví dụ khi khách đổi lựa chọn trên trang thanh toán:

```ruby
checkout = Checkout.new(small)
puts checkout.total

checkout.shipping = ExpressShipping.new
puts checkout.total
```
```
225000
250000
```

#### Phiên bản Ruby: lambda là strategy

Nhiều strategy chỉ là **một hàm**. Trong Java phải tạo class cho mỗi hàm; trong Ruby, lambda có sẵn <mark>call</mark>:

```ruby
pickup = ->(_order) { 0 }
flat_30k = ->(_order) { 30_000 }

puts Checkout.new(small, shipping: pickup).total
puts Checkout.new(small, shipping: flat_30k).total
```
```
200000
230000
```

Kết hợp với Hash, ta có bảng strategy chọn theo lựa chọn của người dùng (lại là Simple Factory ở bài 3):

```ruby
SHIPPING = {
  "standard" => StandardShipping.new,
  "express" => ExpressShipping.new,
  "pickup" => ->(_order) { 0 },
  "promo" => FreeShippingOver.new(500_000, StandardShipping.new)
}.freeze

%w[standard express pickup promo].each do |choice|
  fee = Checkout.new(big, shipping: SHIPPING.fetch(choice)).shipping_fee
  puts "#{choice.ljust(8)} #{fee}"
end
```
```
standard 25000
express  50000
pickup   0
promo    0
```

Quy tắc chọn: strategy không có trạng thái, một hai dòng thì dùng lambda; có cấu hình (ngưỡng, strategy dự phòng), có nhiều method, hoặc cần đặt tên rõ ràng để test riêng thì dùng class.

#### Block: strategy mà bạn dùng hằng ngày

Mọi method nhận block để quyết định "làm thế nào" đều đang dùng Strategy. <mark>sort_by</mark> lo phần sắp xếp, block lo phần "so sánh theo cái gì":

```ruby
Product = Data.define(:name, :price, :sold)

products = [
  Product.new("Phở bò", 55_000, 120),
  Product.new("Bánh mì", 25_000, 300),
  Product.new("Bún chả", 45_000, 80)
]

def ranking(products, &by) = products.sort_by(&by).map(&:name)

p ranking(products, &:price)
p ranking(products) { |p| -p.sold }
p ranking(products) { |p| -p.price }
```
```
["Bánh mì", "Bún chả", "Phở bò"]
["Bánh mì", "Phở bò", "Bún chả"]
["Phở bò", "Bún chả", "Bánh mì"]
```

<mark>&:price</mark> cũng là strategy: <mark>Symbol#to_proc</mark> biến symbol thành một proc gọi method cùng tên.

#### Strategy trong Ruby và Rails

- **Warden / Devise**: mỗi cách đăng nhập (mật khẩu, "ghi nhớ đăng nhập", token API) là một *strategy*, đúng tên gọi trong code của Warden. Warden thử lần lượt các strategy đã cấu hình cho tới khi một cái thành công.
- **OmniAuth**: mỗi nhà cung cấp (Google, GitHub...) là một strategy với cùng interface <mark>request_phase</mark>/<mark>callback_phase</mark>.
- <mark>Comparable</mark>, <mark>sort</mark>, <mark>min_by</mark>, <mark>group_by</mark>, <mark>Hash.new { ... }</mark>: thuật toán cố định, phần thay đổi truyền vào bằng block.
- **Callback dạng object**: <mark>before_save NormalizePhone.new</mark> nhận một object có method <mark>before_save(record)</mark>, đổi được cách chuẩn hóa mà không sửa model.

#### Strategy, State và Template Method

Ba pattern này đều nói về "phần hành vi thay đổi", dễ nhầm:

| | Strategy | State (bài 13) | Template Method (bài 14) |
|---|---|---|---|
| Thay đổi bằng | Composition: giữ một object | Composition: giữ một object | Kế thừa: ghi đè method |
| Ai chọn | Bên ngoài chọn và truyền vào | Object tự chuyển state theo sự kiện | Chọn class con lúc viết code |
| Các biến thể biết nhau? | Không | Có, state biết state kế tiếp | Không |

#### Khi nào dùng

| Nên | Không nên |
|---|---|
| Một thuật toán có nhiều biến thể, chọn lúc chạy | Chỉ có hai biến thể và chẳng bao giờ thêm: một <mark>if</mark> rõ ràng hơn |
| Cái <mark>case</mark> chọn cách tính cứ phình to theo yêu cầu nghiệp vụ | Strategy cần quá nhiều dữ liệu nội bộ của context: có lẽ ranh giới bị cắt sai chỗ |
| Muốn test riêng từng công thức | Bên gọi không biết nên chọn strategy nào: cần thêm một lớp quyết định |

#### Tóm tắt

- Strategy = mỗi biến thể thuật toán là một object chung interface; context giữ và gọi nó.
- Đặt tên interface là <mark>call</mark> để lambda, <mark>Method</mark>, proc cũng dùng được.
- Strategy nhỏ ghép thành strategy lớn (khuyến mãi bọc cách tính gốc).
- Block trong Ruby chính là strategy ở dạng gọn nhất.

Bài tiếp theo: **Observer**, khi một sự kiện cần báo cho nhiều bên mà bên phát không muốn biết bên nhận là ai.
