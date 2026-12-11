-- Auction images: JPG, PNG, WebP or AVIF only (GIF no longer accepted).
-- Storage refuses any other type, whatever the browser sends.
update storage.buckets
   set allowed_mime_types = array['image/jpeg','image/png','image/webp','image/avif']
 where id = 'auction-images';
