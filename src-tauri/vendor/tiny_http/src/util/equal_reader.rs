use std::io::Read;
use std::io::Result as IoResult;
use std::io::{Error as IoError, ErrorKind};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::channel;
use std::sync::mpsc::{Receiver, Sender};
use std::sync::Arc;

/// COORBIT PATCH (B421): the most leftover body bytes a connection skips to stay usable; a larger
/// leftover closes the connection instead of being read.
pub const MAX_SKIPPED_BODY: usize = 4 * 1024 * 1024;

/// COORBIT PATCH (B421): the size of the buffer a leftover body is skipped through.
const SKIP_CHUNK: usize = 8 * 1024;

/// A `Reader` that reads exactly the number of bytes from a sub-reader.
///
/// If the limit is reached, it returns EOF.
///
/// COORBIT PATCH (B421): if the limit is not reached when the destructor is called, the rest is
/// NOT read here. Upstream drained it on the dropping thread into one `vec![0; remaining]`: a
/// declared `Content-Length` of 100 GB with no body aborted the process on that allocation, and a
/// declared body never sent blocked the dropping thread (the app's request handler) for good. The
/// size of the rest is handed to the connection instead ([`SkipUnreadBody`]), whose own thread
/// skips it through a small buffer before the next request, or closes the connection when it is
/// over [`MAX_SKIPPED_BODY`].
pub struct EqualReader<R>
where
    R: Read,
{
    reader: R,
    size: usize,
    last_read_signal: Sender<IoResult<()>>,
    unread: Option<Arc<AtomicUsize>>,
}

impl<R> EqualReader<R>
where
    R: Read,
{
    pub fn new(reader: R, size: usize) -> (EqualReader<R>, Receiver<IoResult<()>>) {
        let (tx, rx) = channel();

        let r = EqualReader {
            reader,
            size,
            last_read_signal: tx,
            unread: None,
        };

        (r, rx)
    }

    /// COORBIT PATCH (B421): where the destructor leaves the size of a body not read to its end.
    pub fn with_unread_counter(mut self, unread: Option<Arc<AtomicUsize>>) -> Self {
        self.unread = unread;
        self
    }
}

impl<R> Read for EqualReader<R>
where
    R: Read,
{
    fn read(&mut self, buf: &mut [u8]) -> IoResult<usize> {
        if self.size == 0 {
            return Ok(0);
        }

        let buf = if buf.len() < self.size {
            buf
        } else {
            &mut buf[..self.size]
        };

        match self.reader.read(buf) {
            Ok(len) => {
                self.size -= len;
                Ok(len)
            }
            err @ Err(_) => err,
        }
    }
}

impl<R> Drop for EqualReader<R>
where
    R: Read,
{
    fn drop(&mut self) {
        // COORBIT PATCH (B421): no drain on this thread (see the type). Stored before `reader`
        // drops, which is what hands the stream on to the connection's next request.
        if let Some(unread) = &self.unread {
            unread.store(self.size, Ordering::SeqCst);
        }
        self.last_read_signal.send(Ok(())).ok();
    }
}

/// COORBIT PATCH (B421): a connection's reader that first skips the part of the previous request's
/// body the app left unread (through a fixed buffer), so the next request is parsed where it
/// starts. A leftover over [`MAX_SKIPPED_BODY`], or a client that closes or fails before sending
/// it, makes every read fail: the connection closes.
pub struct SkipUnreadBody<R> {
    inner: R,
    unread: Arc<AtomicUsize>,
}

impl<R> SkipUnreadBody<R> {
    pub fn new(inner: R, unread: Arc<AtomicUsize>) -> Self {
        SkipUnreadBody { inner, unread }
    }
}

impl<R: Read> Read for SkipUnreadBody<R> {
    fn read(&mut self, buf: &mut [u8]) -> IoResult<usize> {
        let mut rest = self.unread.load(Ordering::SeqCst);
        if rest == 0 {
            return self.inner.read(buf);
        }
        if rest > MAX_SKIPPED_BODY {
            return Err(IoError::new(
                ErrorKind::ConnectionAborted,
                "the previous request's unread body is too large to skip",
            ));
        }
        let mut chunk = [0u8; SKIP_CHUNK];
        while rest > 0 {
            let want = rest.min(SKIP_CHUNK);
            match self.inner.read(&mut chunk[..want]) {
                Ok(0) => {
                    return Err(IoError::new(
                        ErrorKind::ConnectionAborted,
                        "connection closed inside a request body",
                    ))
                }
                Ok(n) => {
                    rest -= n;
                    self.unread.store(rest, Ordering::SeqCst);
                }
                Err(e) if e.kind() == ErrorKind::Interrupted => {}
                // a timeout here is not an idle connection (that answers 408): close quietly
                Err(e) => return Err(IoError::new(ErrorKind::ConnectionAborted, e)),
            }
        }
        self.inner.read(buf)
    }
}

/// COORBIT PATCH (B421): a chunked request body. Whatever the app read of it, the connection
/// closes after the request: an unread rest has no size to skip, and parsing it as the next
/// request is what upstream did.
pub struct CloseAfter<R> {
    inner: R,
    unread: Option<Arc<AtomicUsize>>,
}

impl<R> CloseAfter<R> {
    pub fn new(inner: R, unread: Option<Arc<AtomicUsize>>) -> Self {
        CloseAfter { inner, unread }
    }
}

impl<R: Read> Read for CloseAfter<R> {
    fn read(&mut self, buf: &mut [u8]) -> IoResult<usize> {
        self.inner.read(buf)
    }
}

impl<R> Drop for CloseAfter<R> {
    fn drop(&mut self) {
        // before `inner` drops and hands the stream on
        if let Some(unread) = &self.unread {
            unread.store(usize::MAX, Ordering::SeqCst);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{CloseAfter, EqualReader, SkipUnreadBody, MAX_SKIPPED_BODY};
    use std::io::Read;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn test_limit() {
        use std::io::Cursor;

        let mut org_reader = Cursor::new("hello world".to_string().into_bytes());

        {
            let (mut equal_reader, _) = EqualReader::new(org_reader.by_ref(), 5);

            let mut string = String::new();
            equal_reader.read_to_string(&mut string).unwrap();
            assert_eq!(string, "hello");
        }

        let mut string = String::new();
        org_reader.read_to_string(&mut string).unwrap();
        assert_eq!(string, " world");
    }

    // COORBIT PATCH (B421): upstream's `test_not_enough` asserted the drain in the destructor; the
    // rest is now left for the connection, and skipped there.
    #[test]
    fn unread_rest_is_left_for_the_connection_and_skipped_there() {
        use std::io::Cursor;

        let unread = Arc::new(AtomicUsize::new(0));
        let mut conn = SkipUnreadBody::new(Cursor::new(b"hello world".to_vec()), unread.clone());

        {
            let (equal_reader, _) = EqualReader::new(conn.by_ref(), 5);
            let mut equal_reader = equal_reader.with_unread_counter(Some(unread.clone()));

            let mut vec = [0];
            equal_reader.read_exact(&mut vec).unwrap();
            assert_eq!(vec[0], b'h');
        }

        assert_eq!(unread.load(Ordering::SeqCst), 4);
        let mut string = String::new();
        conn.read_to_string(&mut string).unwrap();
        assert_eq!(string, " world");
        assert_eq!(unread.load(Ordering::SeqCst), 0);
    }

    #[test]
    fn huge_declared_size_drops_without_reading_and_closes_the_connection() {
        let unread = Arc::new(AtomicUsize::new(0));
        let (equal_reader, _) = EqualReader::new(std::io::empty(), usize::MAX);
        drop(equal_reader.with_unread_counter(Some(unread.clone())));
        assert_eq!(unread.load(Ordering::SeqCst), usize::MAX);
        let mut conn = SkipUnreadBody::new(&b"GET / HTTP/1.1\r\n"[..], unread);
        assert!(conn.read(&mut [0; 4]).is_err());
    }

    #[test]
    fn a_leftover_up_to_the_cap_is_skipped_and_one_over_it_is_not() {
        let mut bytes = vec![b'x'; MAX_SKIPPED_BODY];
        bytes.extend_from_slice(b"GET");
        let unread = Arc::new(AtomicUsize::new(MAX_SKIPPED_BODY));
        let mut conn = SkipUnreadBody::new(&bytes[..], unread.clone());
        let mut next = [0u8; 3];
        conn.read_exact(&mut next).unwrap();
        assert_eq!(&next, b"GET");

        unread.store(MAX_SKIPPED_BODY + 1, Ordering::SeqCst);
        let mut conn = SkipUnreadBody::new(&bytes[..], unread);
        assert!(conn.read(&mut next).is_err());
    }

    #[test]
    fn a_client_that_closes_inside_the_leftover_closes_the_connection() {
        let unread = Arc::new(AtomicUsize::new(10));
        let mut conn = SkipUnreadBody::new(&b"short"[..], unread);
        assert!(conn.read(&mut [0; 4]).is_err());
    }

    #[test]
    fn a_chunked_body_closes_the_connection_after_its_request() {
        let unread = Arc::new(AtomicUsize::new(0));
        let mut body = CloseAfter::new(&b"abc"[..], Some(unread.clone()));
        let mut s = String::new();
        body.read_to_string(&mut s).unwrap();
        assert_eq!(s, "abc");
        assert_eq!(unread.load(Ordering::SeqCst), 0, "readable while the request lives");
        drop(body);
        assert_eq!(unread.load(Ordering::SeqCst), usize::MAX);
    }

    #[test]
    fn a_body_read_to_its_end_leaves_nothing() {
        use std::io::Cursor;

        let unread = Arc::new(AtomicUsize::new(0));
        let (equal_reader, _) = EqualReader::new(Cursor::new(b"hello".to_vec()), 5);
        let mut equal_reader = equal_reader.with_unread_counter(Some(unread.clone()));
        let mut string = String::new();
        equal_reader.read_to_string(&mut string).unwrap();
        drop(equal_reader);
        assert_eq!(unread.load(Ordering::SeqCst), 0);
    }
}
