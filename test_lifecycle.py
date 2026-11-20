import unittest
from lifecycle import PageLifecycle


class LifecycleTests(unittest.TestCase):
    def setUp(self):
        self.now = 0
        self.life = PageLifecycle(close_grace=10, startup_grace=60, clock=lambda: self.now)

    def test_unopened_service_expires_without_health_poll_renewal(self):
        self.now = 59
        self.assertFalse(self.life.begin_shutdown())
        self.life.snapshot()
        self.now = 60
        self.assertTrue(self.life.begin_shutdown())

    def test_last_page_close_waits_ten_seconds(self):
        a = self.life.open('first')
        self.now = 20
        self.life.close(a)
        self.now = 29
        self.assertFalse(self.life.begin_shutdown())
        self.now = 30
        self.assertTrue(self.life.begin_shutdown())

    def test_other_page_prevents_shutdown(self):
        a = self.life.open('first')
        b = self.life.open('second')
        self.life.close(a)
        self.now = 10000
        self.assertFalse(self.life.begin_shutdown())
        self.assertTrue(self.life.connection_alive(b))

    def test_reload_and_late_close_do_not_remove_new_page(self):
        old = self.life.open('old-document')
        self.life.close_page('old-document')
        self.now = 5
        new = self.life.open('new-document')
        self.life.close(old)
        self.life.close_page('old-document')
        self.now = 100
        self.assertFalse(self.life.begin_shutdown())
        self.assertTrue(self.life.connection_alive(new))

    def test_reconnection_does_not_close_replacement_stream(self):
        old = self.life.open('one-document')
        new = self.life.open('one-document')
        self.life.close(old)
        self.assertTrue(self.life.connection_alive(new))
        self.assertEqual(self.life.snapshot()['pages'], 1)

    def test_busy_task_defers_shutdown_until_finished(self):
        a = self.life.open('first')
        self.life.close(a)
        self.now = 100
        self.assertFalse(self.life.begin_shutdown(busy=True))
        self.assertTrue(self.life.begin_shutdown(busy=False))

    def test_explicit_quit_closes_all_pages_after_busy_task(self):
        self.life.open('first')
        self.life.open('second')
        self.life.request_quit()
        self.assertIsNone(self.life.open('late'))
        self.assertFalse(self.life.begin_shutdown(busy=True))
        self.assertTrue(self.life.begin_shutdown())

    def test_background_tab_has_no_timer_deadline(self):
        a = self.life.open('background')
        self.now = 86400 * 30
        self.assertFalse(self.life.begin_shutdown())
        self.assertTrue(self.life.connection_alive(a))

    def test_launcher_can_extend_close_grace_but_not_reverse_quit(self):
        a = self.life.open('first')
        self.life.close(a)
        self.now = 9
        self.assertTrue(self.life.keep_launch_alive())
        self.now = 25
        self.assertFalse(self.life.begin_shutdown())
        self.life.request_quit()
        self.assertFalse(self.life.keep_launch_alive())
        self.assertTrue(self.life.begin_shutdown())


if __name__ == '__main__':
    unittest.main()
